package ca.digitalcave.buddi.live.security;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import javax.crypto.SecretKey;

import org.apache.ibatis.session.SqlSession;
import org.restlet.Context;
import org.restlet.Request;
import org.restlet.Response;
import org.restlet.data.Cookie;
import org.restlet.data.CookieSetting;
import org.restlet.data.Form;
import org.restlet.data.Method;
import org.restlet.data.Status;
import org.restlet.ext.json.JsonRepresentation;
import org.restlet.routing.Filter;

import ca.digitalcave.buddi.live.db.LoginSession;
import ca.digitalcave.buddi.live.db.LoginSessions;
import ca.digitalcave.buddi.live.model.User;
import ca.digitalcave.moss.crypto.Crypto;
import ca.digitalcave.moss.crypto.Crypto.CryptoException;
import ca.digitalcave.moss.restlet.CookieAuthenticator;

public final class BuddiSessionFilter extends Filter implements AutoCloseable {
	static final String SESSION_ATTRIBUTE = BuddiSessionFilter.class.getName();
	static final String LOGIN_USER_ATTRIBUTE = SESSION_ATTRIBUTE + ".login";
	static final String VERIFIED_USER_ATTRIBUTE = SESSION_ATTRIBUTE + ".verified";
	private static final String CREDENTIAL = "buddiCredential";
	private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{43}");
	private static final int MAX_PENDING = 1024;
	private static final long PENDING_MILLIS = Duration.ofMinutes(10).toMillis();

	private final BuddiLiveAuthenticationHelper helper;
	private final SessionSealer sealer;
	private final String cookieName;
	// An encrypted account still needs the submitted password until 2FA completes.
	// Pending passwords never survive a restart or enter PostgreSQL.
	private final Map<String, PendingPassword> pending = new ConcurrentHashMap<>();
	private final ScheduledExecutorService cleaner = Executors.newSingleThreadScheduledExecutor(
			Thread.ofPlatform().daemon().name("buddi-session-cleaner").factory());

	public BuddiSessionFilter(Context context, BuddiLiveAuthenticationHelper helper) throws IOException {
		super(context);
		this.helper = helper;
		this.cookieName = helper.getCookieName();
		sealer = new SessionSealer(helper.getApplication().getConfigProperties());
		cleaner.scheduleWithFixedDelay(this::expire, 1, 1, TimeUnit.MINUTES);
	}

	@Override
	protected int beforeHandle(Request request, Response response) {
		final Cookie cookie = request.getCookies().getFirst(cookieName);
		if (cookie == null) {
			return CONTINUE;
		}
		request.getCookies().removeAll(cookieName);
		if (cookie.getValue() == null || !TOKEN.matcher(cookie.getValue()).matches()) {
			return CONTINUE;
		}
		try (SqlSession sql = helper.getApplication().getSqlSessionFactory().openSession(true)) {
			final LoginSession row = sql.getMapper(LoginSessions.class).find(SessionSealer.hash(cookie.getValue()));
			if (row != null) {
				final Form auth = new Form(sealer.open(authContext(row.id(), row.userId(), row.tokenHash()), row.authState()));
				final String credential = auth.getFirstValue(CREDENTIAL);
				auth.removeAll(CREDENTIAL);
				final PendingPassword password = row.currentToken() ? pending.get(row.id()) : null;
				if (password != null && password.expiresAt() > System.currentTimeMillis()) {
					auth.set(CookieAuthenticator.FIELD_PASSWORD, password.value());
				}
				cookie.setValue(helper.getCrypto().encrypt(helper.getKey(), auth.getQueryString()));
				request.getCookies().add(cookie);
				request.getAttributes().put(SESSION_ATTRIBUTE, new Session(row, credential, sealer));
			}
		}
		catch (GeneralSecurityException | CryptoException e) {
			getLogger().warning("Could not open the stored login session");
		}
		return CONTINUE;
	}

	@Override
	protected void afterHandle(Request request, Response response) {
		final Session previous = (Session) request.getAttributes().remove(SESSION_ATTRIBUTE);
		final User login = (User) request.getAttributes().remove(LOGIN_USER_ATTRIBUTE);
		final User verified = (User) request.getAttributes().remove(VERIFIED_USER_ATTRIBUTE);
		request.getCookies().removeAll(cookieName);

		if (login == null && previous != null && previous.row.currentToken() && previous.row.renewalDue()
				&& verified != null && response.getStatus().isSuccess()
				&& response.getCookieSettings().getFirst(cookieName) == null) {
			CookieAuthenticator.setEncryptedCookieFromChallengeResponse(request, response, helper);
		}
		final CookieSetting cookie = response.getCookieSettings().getFirst(cookieName);
		if (cookie == null) {
			return;
		}
		// Moss issues an internal cookie. Remove it before processing so an error
		// cannot send the embedded credentials to the browser.
		response.getCookieSettings().removeAll(cookieName);
		try (SqlSession sql = helper.getApplication().getSqlSessionFactory().openSession()) {
			final LoginSessions sessions = sql.getMapper(LoginSessions.class);
			if (cookie.getMaxAge() == 0 || cookie.getValue() == null || cookie.getValue().isEmpty()) {
				if (previous != null) {
					sessions.delete(previous.row.id());
					pending.remove(previous.row.id());
					sql.commit();
				}
				response.getCookieSettings().add(cookie);
				return;
			}
			if (login == null && (previous == null || !previous.row.currentToken() || verified == null)) {
				return;
			}

			final User user = login != null ? login : verified;
			final Form auth = new Form(Crypto.decrypt(helper.getKey(), cookie.getValue()));
			final String password = auth.getFirstValue(CookieAuthenticator.FIELD_PASSWORD);
			auth.removeAll(CookieAuthenticator.FIELD_PASSWORD);
			auth.set(CREDENTIAL, SessionSealer.hash(user.getSecretString()));
			final String path = request.getOriginalRef().getPath().replaceFirst("\\.[^/]+$", "");
			final boolean secondFactorPost = Method.POST.equals(request.getMethod())
					&& (path.endsWith("/authentication/totpToken") || path.endsWith("/authentication/totpSetup"));
			final boolean complete = !user.isTwoFactorRequired()
					|| (Boolean.parseBoolean(auth.getFirstValue(CookieAuthenticator.FIELD_TWO_FACTOR_VALIDATED))
						&& hasValidatedIdentifier(auth));

			if (login == null && !secondFactorPost && !previous.row.renewalDue()) {
				// Moss also emits cookies for internal changes such as TOTP setup.
				// Keep the browser token and DB expiry stable until actual renewal.
				sessions.updateAuth(previous.row.id(), previous.row.tokenHash(),
						sealer.seal(authContext(previous.row.id(), user.getId(), previous.row.tokenHash()), auth.getQueryString()));
				sql.commit();
				return;
			}

			final String id = login == null ? previous.row.id() : UUID.randomUUID().toString();
			String sealedKey = null;
			if (complete && user.isEncrypted() && (login != null || previous.row.dataKey() == null)) {
				if (password == null) {
					sessions.delete(id);
					sql.commit();
					response.setStatus(Status.CLIENT_ERROR_UNAUTHORIZED);
					response.setEntity(new JsonRepresentation(Map.of("success", false, "msg", "Please sign in again to unlock your encrypted data.")));
					return;
				}
				final String wrapper = user.getEncryptionKey();
				final SecretKey dataKey = DataKeyWrapper.unwrap(password, wrapper);
				final String currentWrapper = DataKeyWrapper.isLegacy(wrapper)
						? helper.migrateDataKey(user, wrapper, dataKey, password) : wrapper;
				sealedKey = sealDataKey(user.getId(), currentWrapper, dataKey);
			}
			final String token = SessionSealer.newToken();
			final String hash = SessionSealer.hash(token);
			final String state = sealer.seal(authContext(id, user.getId(), hash), auth.getQueryString());
			final int written;
			if (login != null) {
				if (previous != null) {
					sessions.delete(previous.row.id());
					pending.remove(previous.row.id());
				}
				written = sessions.insert(id, user.getId(), hash, state, sealedKey, cookie.getMaxAge());
			}
			else {
				written = sessions.rotate(id, previous.row.tokenHash(), hash, state, sealedKey,
						cookie.getMaxAge(), !secondFactorPost);
			}
			sql.commit();
			if (written == 1) {
				if (login != null && !complete && user.isEncrypted() && password != null && pending.size() < MAX_PENDING) {
					pending.put(id, new PendingPassword(user.getId(), password, System.currentTimeMillis() + PENDING_MILLIS));
				}
				else if (complete) {
					pending.remove(id);
				}
				cookie.setValue(token);
				response.getCookieSettings().add(cookie);
			}
		}
		catch (GeneralSecurityException | CryptoException e) {
			getLogger().warning("Could not save the login session");
			response.setStatus(Status.SERVER_ERROR_INTERNAL);
			response.setEntity(new JsonRepresentation(Map.of("success", false, "msg", "Could not save the login session.")));
		}
	}

	private static String authContext(String id, int userId, String hash) {
		return "auth:" + id + ":" + userId + ":" + hash;
	}

	private static String dataContext(int userId, String wrapper) {
		return "key:" + userId + ":" + SessionSealer.hash(wrapper);
	}

	private String sealDataKey(int userId, String wrapper, SecretKey key) throws GeneralSecurityException {
		return sealer.seal(dataContext(userId, wrapper), Crypto.encodeSecretKey(key));
	}

	public void updateDataKeys(SqlSession sql, int userId, String wrapper, SecretKey key) throws CryptoException {
		try {
			sql.getMapper(LoginSessions.class).updateDataKey(userId, key == null ? null : sealDataKey(userId, wrapper, key));
		}
		catch (GeneralSecurityException e) {
			throw new CryptoException("Could not seal the session data key", e);
		}
	}

	public void revokeUser(int userId) {
		try (SqlSession sql = helper.getApplication().getSqlSessionFactory().openSession()) {
			sql.getMapper(LoginSessions.class).deleteForUser(userId);
			sql.commit();
		}
		pending.values().removeIf(password -> password.userId() == userId);
	}

	private void expire() {
		final long now = System.currentTimeMillis();
		pending.values().removeIf(password -> password.expiresAt() <= now);
		try (SqlSession sql = helper.getApplication().getSqlSessionFactory().openSession()) {
			sql.getMapper(LoginSessions.class).deleteExpired();
			sql.commit();
		}
		catch (RuntimeException e) {
			getLogger().warning("Could not clean up expired login sessions");
		}
	}

	@Override
	public void close() {
		cleaner.shutdownNow();
		pending.clear();
	}

	private record PendingPassword(int userId, String value, long expiresAt) {
	}

	record LoginProof(int userId, String credentialHash) {
	}

	static final class Session {
		private final LoginSession row;
		private final LoginProof proof;
		private final SessionSealer sealer;

		private Session(LoginSession row, String credential, SessionSealer sealer) {
			this.row = row;
			proof = new LoginProof(row.userId(), credential);
			this.sealer = sealer;
		}

		LoginProof loginProof() {
			return proof;
		}

		SecretKey unlock(User user) throws CryptoException {
			if (row.dataKey() == null) {
				throw new CryptoException("Sign in again to unlock encrypted data");
			}
			try {
				return Crypto.recoverSecretKey(sealer.open(dataContext(user.getId(), user.getEncryptionKey()), row.dataKey()));
			}
			catch (GeneralSecurityException e) {
				throw new CryptoException("Could not open the session data key", e);
			}
		}
	}

	private static boolean hasValidatedIdentifier(Form auth) {
		final String identifier = auth.getFirstValue(CookieAuthenticator.FIELD_IDENTIFIER);
		return identifier != null && identifier.equals(auth.getFirstValue(CookieAuthenticator.FIELD_TWO_FACTOR_VALIDATED_IDENTIFIER));
	}
}
