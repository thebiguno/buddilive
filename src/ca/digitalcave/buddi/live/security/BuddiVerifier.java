package ca.digitalcave.buddi.live.security;

import org.restlet.Request;
import org.restlet.Response;
import org.restlet.data.ChallengeResponse;
import org.restlet.data.Method;
import org.restlet.data.Protocol;

import ca.digitalcave.buddi.live.model.User;
import ca.digitalcave.moss.restlet.CookieAuthenticator;
import ca.digitalcave.moss.restlet.security.CookieVerifier;

public class BuddiVerifier extends CookieVerifier {
	private final BuddiLiveAuthenticationHelper helper;

	public BuddiVerifier(BuddiLiveAuthenticationHelper helper) {
		super(helper);
		this.helper = helper;
	}

	@Override
	public int verify(Request request, Response response) {
		if (Protocol.RIAP.equals(request.getProtocol())) {
			return verifyRiap(request, response);
		}
		final ChallengeResponse challenge = request.getChallengeResponse();
		final Object state = request.getAttributes().get(BuddiSessionFilter.SESSION_ATTRIBUTE);
		if (challenge == null || !(state instanceof BuddiSessionFilter.Session session)) {
			return RESULT_INVALID;
		}
		final User user = helper.authenticateSession(challenge, session.loginProof());
		if (user == null) {
			request.setChallengeResponse(null);
			request.getClientInfo().setUser(null);
			return RESULT_INVALID;
		}
		if (user.isTwoFactorSetup()) {
			CookieAuthenticator.setTwoFactorSetup(challenge);
		}
		if (user.isTwoFactorRequired()) {
			CookieAuthenticator.setTwoFactorRequired(challenge);
		}
		if (CookieAuthenticator.isAuthenticationValid(challenge)) {
			if (CookieAuthenticator.isImpersonating(challenge)) {
				user.setImpersonatedIdentifier(challenge.getIdentifier());
			}
			// Do not migrate in a mutation request that may already hold database locks.
			user.setDataKeyAccess(account -> session.unlock(account, Method.GET.equals(request.getMethod()), helper));
			request.getClientInfo().setUser(user);
			addPrincipals(request, user);
			return RESULT_VALID;
		}
		// Keep a primary-only session available for Moss's second-factor flow.
		request.getClientInfo().setUser(null);
		return CookieAuthenticator.isPrimaryAuthenticationValid(challenge) ? RESULT_VALID : RESULT_INVALID;
	}
}
