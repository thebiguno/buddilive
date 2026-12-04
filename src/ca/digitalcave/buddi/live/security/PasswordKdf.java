package ca.digitalcave.buddi.live.security;

import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.concurrent.Semaphore;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

import org.restlet.data.Status;
import org.restlet.resource.ResourceException;

/** Limits concurrent password derivations across login and data-key operations. */
final class PasswordKdf {
	private static final Semaphore DERIVATIONS = new Semaphore(4);

	private PasswordKdf() {
	}

	static byte[] deriveSha256(String password, byte[] salt, int iterations, int bytes) throws GeneralSecurityException {
		acquire();
		final char[] characters = password.toCharArray();
		try {
			final PBEKeySpec spec = new PBEKeySpec(characters, salt, iterations, bytes * Byte.SIZE);
			try {
				return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
			}
			finally {
				spec.clearPassword();
			}
		}
		finally {
			Arrays.fill(characters, '\0');
			release();
		}
	}

	static void acquire() {
		if (!DERIVATIONS.tryAcquire()) {
			throw new ResourceException(Status.SERVER_ERROR_SERVICE_UNAVAILABLE, "Password service is busy. Please retry.");
		}
	}

	static void release() {
		DERIVATIONS.release();
	}
}
