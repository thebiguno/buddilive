package ca.digitalcave.buddi.live.security;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.Semaphore;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

import org.restlet.data.Status;
import org.restlet.resource.ResourceException;

import ca.digitalcave.moss.crypto.Crypto;
import ca.digitalcave.moss.crypto.Crypto.CryptoException;

public final class DataKeyWrapper {
	private static final String VERSION = "buddi-key-v2";
	private static final int ITERATIONS = 600_000;
	private static final String HEADER = VERSION + ":" + ITERATIONS;
	private static final int KEY_BYTES = 32;
	private static final int SALT_BYTES = 32;
	private static final int NONCE_BYTES = 12;
	private static final int TAG_BYTES = 16;
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final Semaphore DERIVATIONS = new Semaphore(4);

	private DataKeyWrapper() {
	}

	public static boolean isLegacy(String wrapped) {
		return !wrapped.startsWith("buddi-key-");
	}

	public static String wrap(String password, SecretKey key) throws CryptoException {
		final byte[] salt = new byte[SALT_BYTES];
		final byte[] nonce = new byte[NONCE_BYTES];
		RANDOM.nextBytes(salt);
		RANDOM.nextBytes(nonce);
		final byte[] encoded = key.getEncoded();
		try {
			if (!"AES".equals(key.getAlgorithm()) || !isAesKeyLength(encoded.length)) {
				throw new CryptoException("Unsupported data key");
			}
			final byte[] ciphertext = cipher(Cipher.ENCRYPT_MODE, password, salt, nonce).doFinal(encoded);
			final Base64.Encoder base64 = Base64.getEncoder();
			return HEADER + ":" + base64.encodeToString(salt) + ":" + base64.encodeToString(nonce)
					+ ":" + base64.encodeToString(ciphertext);
		}
		catch (GeneralSecurityException e) {
			throw new CryptoException("Could not wrap the data key", e);
		}
		finally {
			Arrays.fill(encoded, (byte) 0);
		}
	}

	public static SecretKey unwrap(String password, String wrapped) throws CryptoException {
		try {
			final String[] parts = wrapped.split(":", -1);
			if (isLegacy(wrapped)) {
				// Moss accepts two historical password-wrapped formats. Bound the work
				// before handing values from the database to its legacy decoder.
				final int iterationIndex;
				if (parts.length == 4) {
					iterationIndex = 0;
				}
				else if (parts.length == 5 && ("0".equals(parts[0]) || "1".equals(parts[0]))) {
					iterationIndex = 1;
				}
				else {
					throw new CryptoException("Unknown legacy data key wrapper");
				}
				final int rounds = Integer.parseInt(parts[iterationIndex]);
				if (rounds < 1 || rounds > ITERATIONS) {
					throw new CryptoException("Invalid legacy data key iterations");
				}
				acquireDerivation();
				try {
					return Crypto.recoverSecretKey(Crypto.decrypt(password, wrapped));
				}
				finally {
					DERIVATIONS.release();
				}
			}
			if (parts.length != 5 || !VERSION.equals(parts[0]) || !Integer.toString(ITERATIONS).equals(parts[1])) {
				throw new CryptoException("Unknown data key wrapper");
			}
			final Base64.Decoder base64 = Base64.getDecoder();
			final byte[] salt = base64.decode(parts[2]);
			final byte[] nonce = base64.decode(parts[3]);
			final byte[] ciphertext = base64.decode(parts[4]);
			if (salt.length != SALT_BYTES || nonce.length != NONCE_BYTES || !isAesKeyLength(ciphertext.length - TAG_BYTES)) {
				throw new CryptoException("Invalid data key wrapper length");
			}
			final byte[] plaintext = cipher(Cipher.DECRYPT_MODE, password, salt, nonce).doFinal(ciphertext);
			try {
				return new SecretKeySpec(plaintext, "AES");
			}
			finally {
				Arrays.fill(plaintext, (byte) 0);
			}
		}
		catch (GeneralSecurityException | IllegalArgumentException e) {
			throw new CryptoException("Could not open the stored data key", e);
		}
	}

	private static boolean isAesKeyLength(int bytes) {
		return bytes == 16 || bytes == 24 || bytes == 32;
	}

	private static Cipher cipher(int mode, String password, byte[] salt, byte[] nonce) throws GeneralSecurityException {
		acquireDerivation();
		final char[] characters = password.toCharArray();
		final PBEKeySpec spec = new PBEKeySpec(characters, salt, ITERATIONS, KEY_BYTES * Byte.SIZE);
		try {
			final byte[] derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
			try {
				final Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
				cipher.init(mode, new SecretKeySpec(derived, "AES"), new GCMParameterSpec(TAG_BYTES * Byte.SIZE, nonce));
				cipher.updateAAD(HEADER.getBytes(StandardCharsets.US_ASCII));
				return cipher;
			}
			finally {
				Arrays.fill(derived, (byte) 0);
			}
		}
		finally {
			spec.clearPassword();
			Arrays.fill(characters, '\0');
			DERIVATIONS.release();
		}
	}

	private static void acquireDerivation() {
		if (!DERIVATIONS.tryAcquire()) {
			throw new ResourceException(Status.SERVER_ERROR_SERVICE_UNAVAILABLE, "Data key service is busy. Please retry.");
		}
	}
}
