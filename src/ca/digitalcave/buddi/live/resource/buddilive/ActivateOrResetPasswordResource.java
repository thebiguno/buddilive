package ca.digitalcave.buddi.live.resource.buddilive;

import java.io.IOException;

import org.apache.commons.lang3.StringUtils;
import org.restlet.data.Form;
import org.restlet.data.MediaType;
import org.restlet.data.Status;
import org.restlet.representation.Representation;
import org.restlet.representation.StringRepresentation;
import org.restlet.representation.Variant;
import org.restlet.resource.ResourceException;

import ca.digitalcave.buddi.live.BuddiApplication;
import ca.digitalcave.moss.restlet.CookieAuthenticator;
import ca.digitalcave.moss.restlet.resource.ResetPasswordResource;

public class ActivateOrResetPasswordResource extends ResetPasswordResource {
	@Override
	protected Representation post(Representation entity, Variant variant) {
		try {
			final Form form = new Form(entity.getText());
			final String token = form.getFirstValue(CookieAuthenticator.FIELD_ACTIVATION_KEY);
			final String password = form.getFirstValue(CookieAuthenticator.FIELD_PASSWORD);
			if (StringUtils.isBlank(token) || StringUtils.isBlank(password) || token.equals(password)) {
				getResponse().setStatus(Status.CLIENT_ERROR_BAD_REQUEST);
				return new StringRepresentation("{\"success\":false}", MediaType.APPLICATION_JSON);
			}
			final BuddiApplication application = (BuddiApplication) getApplication();
			// Reject invalid or expired tokens before allocating a password derivation.
			if (application.getAuthenticationHelper().resetPassword(token, password)) {
				return new StringRepresentation("{\"success\":true}", MediaType.APPLICATION_JSON);
			}
			getResponse().setStatus(Status.CLIENT_ERROR_BAD_REQUEST);
			return new StringRepresentation("{\"success\":false}", MediaType.APPLICATION_JSON);
		}
		catch (IOException e) {
			throw new ResourceException(Status.SERVER_ERROR_INTERNAL, e);
		}
	}
}
