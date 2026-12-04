package ca.digitalcave.buddi.live.security;

import org.restlet.Request;
import org.restlet.Response;
import org.restlet.data.Method;

import ca.digitalcave.buddi.live.model.User;
import ca.digitalcave.moss.restlet.security.CookieVerifier;

public class BuddiVerifier extends CookieVerifier {
	private final BuddiLiveAuthenticationHelper helper;

	public BuddiVerifier(BuddiLiveAuthenticationHelper helper) {
		super(helper);
		this.helper = helper;
	}

	@Override
	public int verify(Request request, Response response) {
		final int result = super.verify(request, response);
		if (result == RESULT_VALID && request.getClientInfo().getUser() instanceof User user
				&& request.getAttributes().get(BuddiSessionFilter.SESSION_ATTRIBUTE) instanceof BuddiSessionFilter.Session session) {
			// The parent installs the user only after all required authentication factors pass.
			// Keep migration out of mutation requests, where the caller may already hold database locks.
			session.bind(user.getId());
			user.setDataKeyAccess(account -> session.unlock(account, Method.GET.equals(request.getMethod()), helper));
		}
		return result;
	}
}
