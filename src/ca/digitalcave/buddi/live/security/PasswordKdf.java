package ca.digitalcave.buddi.live.security;

import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

import org.restlet.data.Status;
import org.restlet.resource.ResourceException;

/** Limits concurrent password derivations across login and data-key operations. */
final class PasswordKdf {
	private static final Semaphore DERIVATIONS = new Semaphore(4);
	private static final long MAX_WAIT_MILLIS = 10_000;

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

	/**
	 * Derivations are slow by design; a waiter queues for a permit instead of
	 * failing immediately, so a login burst drains through the limit rather than
	 * bouncing with 503. Only a wait that exceeds the cap is rejected.
	 */
	static void acquire() {
		try {
			if (!DERIVATIONS.tryAcquire(MAX_WAIT_MILLIS, TimeUnit.MILLISECONDS)) {
				throw new ResourceException(Status.SERVER_ERROR_SERVICE_UNAVAILABLE, "Password service is busy. Please retry.");
			}
		}
		catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new ResourceException(Status.SERVER_ERROR_SERVICE_UNAVAILABLE, "Password service interrupted. Please retry.");
		}
	}

	static void release() {
		DERIVATIONS.release();
	}
}
