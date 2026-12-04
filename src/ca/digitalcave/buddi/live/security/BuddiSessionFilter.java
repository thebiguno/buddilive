package ca.digitalcave.buddi.live.security;

import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import javax.crypto.SecretKey;

import org.restlet.Context;
import org.restlet.Request;
import org.restlet.Response;
import org.restlet.data.Cookie;
import org.restlet.data.CookieSetting;
import org.restlet.data.Method;
import org.restlet.routing.Filter;

import ca.digitalcave.buddi.live.model.User;
import ca.digitalcave.moss.crypto.Crypto.CryptoException;

/** Keeps Moss's authentication state on the server and exposes an opaque browser session ID. */
public final class BuddiSessionFilter extends Filter implements AutoCloseable {
	static final String SESSION_ATTRIBUTE = BuddiSessionFilter.class.getName();
	static final String LOGIN_PROOF_ATTRIBUTE = SESSION_ATTRIBUTE + ".loginProof";
	private static final int MAX_SESSIONS = 4096;
	private static final long KEY_IDLE_NANOS = Duration.ofMinutes(15).toNanos();

	private final String cookieName;
	private final Map<String, Session> sessions = new LinkedHashMap<>(16, 0.75f, true);
	private final ScheduledExecutorService cleaner = Executors.newSingleThreadScheduledExecutor(
			Thread.ofPlatform().daemon().name("buddi-session-cleaner").factory());

	public BuddiSessionFilter(Context context, String cookieName) {
		super(context);
		this.cookieName = cookieName;
		cleaner.scheduleAtFixedRate(this::expire, 5, 5, TimeUnit.SECONDS);
	}

	@Override
	protected int beforeHandle(Request request, Response response) {
		final Cookie cookie = request.getCookies().getFirst(cookieName);
		if (cookie != null) {
			final Session session;
			synchronized (sessions) {
				session = sessions.get(cookie.getValue());
			}
			if (session == null || session.expired(System.currentTimeMillis())) {
				request.getCookies().removeAll(cookieName);
			}
			else {
				request.getAttributes().put(SESSION_ATTRIBUTE, session);
				cookie.setValue(session.authenticationCookie);
			}
		}
		return CONTINUE;
	}

	@Override
	protected void afterHandle(Request request, Response response) {
		final Session previous = (Session) request.getAttributes().remove(SESSION_ATTRIBUTE);
		final LoginProof login = (LoginProof) request.getAttributes().remove(LOGIN_PROOF_ATTRIBUTE);
		if (previous != null) {
			request.getCookies().removeAll(cookieName);
		}
		final CookieSetting cookie = response.getCookieSettings().getFirst(cookieName);
		if (cookie == null) {
			return;
		}
		final String path = request.getOriginalRef().getPath().replaceFirst("\\.[^/]+$", "");
		final boolean rotate = login != null || (Method.POST.equals(request.getMethod())
				&& (path.endsWith("/authentication/totpToken") || path.endsWith("/authentication/totpSetup")));
		synchronized (sessions) {
			final LoginProof proof = login != null ? login : previous == null ? null : previous.loginProof();
			if (previous != null && (rotate || cookie.getMaxAge() == 0)) {
				sessions.remove(previous.id);
				previous.revoked = true;
				previous.key = null;
			}
			if (cookie.getMaxAge() == 0 || cookie.getValue() == null || cookie.getValue().isEmpty()) {
				return;
			}
			if (proof == null) {
				cookie.setValue("");
				cookie.setMaxAge(0);
				return;
			}
			final Session session = previous == null || rotate ? new Session(proof) : previous;
			session.authenticationCookie = cookie.getValue();
			session.expiresAt = Math.min(session.absoluteExpiry,
					System.currentTimeMillis() + TimeUnit.SECONDS.toMillis(cookie.getMaxAge()));
			sessions.put(session.id, session);
			if (sessions.size() > MAX_SESSIONS) {
				final var entries = sessions.values().iterator();
				final Session oldest = entries.next();
				oldest.revoked = true;
				oldest.key = null;
				entries.remove();
			}
			cookie.setValue(session.id);
		}
	}

	public void invalidateKeys(int userId) {
		synchronized (sessions) {
			for (Session session : sessions.values()) {
				if (session.proof.userId() == userId) {
					session.keyGeneration.incrementAndGet();
					session.key = null;
				}
			}
		}
	}

	public void revokeUser(int userId) {
		synchronized (sessions) {
			sessions.values().removeIf(session -> {
				if (session.proof.userId() != userId) {
					return false;
				}
				session.revoked = true;
				session.key = null;
				return true;
			});
		}
	}

	private void expire() {
		final long now = System.currentTimeMillis();
		final long tick = System.nanoTime();
		synchronized (sessions) {
			final var entries = sessions.values().iterator();
			while (entries.hasNext()) {
				final Session session = entries.next();
				if (session.expired(now)) {
					session.revoked = true;
					session.key = null;
					entries.remove();
				}
				else {
					final CachedKey key = session.key;
					if (key != null && key.idle(tick)) {
						session.key = null;
					}
				}
			}
		}
	}

	@Override
	public void close() {
		cleaner.shutdownNow();
		synchronized (sessions) {
			for (Session session : sessions.values()) {
				session.revoked = true;
				session.key = null;
			}
			sessions.clear();
		}
	}

	record LoginProof(int userId, String credentials) {
	}

	static final class Session {
		private final String id = UUID.randomUUID().toString();
		private final long absoluteExpiry = System.currentTimeMillis() + Duration.ofDays(30).toMillis();
		private volatile String authenticationCookie;
		private volatile long expiresAt;
		private volatile boolean revoked;
		private final LoginProof proof;
		private volatile CachedKey key;
		private final AtomicLong keyGeneration = new AtomicLong();

		private boolean expired(long now) {
			return revoked || expiresAt <= now;
		}

		private Session(LoginProof proof) {
			this.proof = proof;
		}

		LoginProof loginProof() {
			return expired(System.currentTimeMillis()) ? null : proof;
		}

		synchronized SecretKey unlock(User user, boolean migrate, BuddiLiveAuthenticationHelper helper) throws CryptoException {
			if (expired(System.currentTimeMillis())) {
				throw new CryptoException("The session expired while opening the data key");
			}
			final String wrapped = user.getEncryptionKey();
			final String credentials = user.getSecretString();
			final long generation = keyGeneration.get();
			final CachedKey cached = key;
			if (cached != null && proof.userId() == user.getId() && cached.matches(wrapped, credentials)
					&& !cached.idle(System.nanoTime()) && !(migrate && cached.shouldRetryMigration())) {
				cached.lastUse = System.nanoTime();
				return cached.key;
			}
			final SecretKey dataKey = DataKeyWrapper.unwrap(user.getPlaintextSecret(), wrapped);
			final String currentWrapper;
			if (migrate && DataKeyWrapper.isLegacy(wrapped)) {
				currentWrapper = helper.migrateDataKey(user, wrapped, dataKey);
			}
			else {
				currentWrapper = wrapped;
			}
			if (!revoked && generation == keyGeneration.get()) {
				key = new CachedKey(wrapped, currentWrapper, credentials, dataKey, migrate);
			}
			return dataKey;
		}
	}

	private static final class CachedKey {
		private final String originalWrapper;
		private final String wrapper;
		private final String credentials;
		private final SecretKey key;
		private final long opened = System.nanoTime();
		private final boolean attemptedMigration;
		private volatile long lastUse = opened;

		private CachedKey(String originalWrapper, String wrapper, String credentials, SecretKey key, boolean attemptedMigration) {
			this.originalWrapper = originalWrapper;
			this.wrapper = wrapper;
			this.credentials = credentials;
			this.key = key;
			this.attemptedMigration = attemptedMigration;
		}

		private boolean matches(String wrapped, String hash) {
			return (wrapper.equals(wrapped) || originalWrapper.equals(wrapped)) && Objects.equals(credentials, hash);
		}

		private boolean shouldRetryMigration() {
			return DataKeyWrapper.isLegacy(wrapper) && (!attemptedMigration || System.nanoTime() - opened >= KEY_IDLE_NANOS);
		}

		private boolean idle(long now) {
			return now - lastUse >= KEY_IDLE_NANOS;
		}
	}
}
