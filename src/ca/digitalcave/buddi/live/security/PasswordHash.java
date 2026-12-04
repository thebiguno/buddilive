package ca.digitalcave.buddi.live.security;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;

import ca.digitalcave.moss.crypto.DefaultHash;
import ca.digitalcave.moss.crypto.Hash;

public final class PasswordHash extends Hash {
	private static final String VERSION = "buddi-password-v1";
	private static final int ITERATIONS = 600_000;
	private static final int SALT_BYTES = 32;
	private static final int HASH_BYTES = 32;
	private static final SecureRandom RANDOM = new SecureRandom();

	@Override
	public String generate(String password) {
		final byte[] salt = new byte[SALT_BYTES];
		RANDOM.nextBytes(salt);
		return generate(salt, password);
	}

	@Override
	protected String generate(byte[] salt, String password) {
		final byte[] hash = derive(password, salt);
		try {
			final Base64.Encoder base64 = Base64.getEncoder();
			return VERSION + ":" + ITERATIONS + ":" + base64.encodeToString(salt) + ":" + base64.encodeToString(hash);
		}
		finally {
			Arrays.fill(hash, (byte) 0);
		}
	}

	static boolean isModern(String encoded) {
		return encoded != null && encoded.startsWith(VERSION + ":");
	}

	public static boolean verify(String encoded, String password) {
		if (encoded == null || password == null) {
			return false;
		}
		final String[] fields = encoded.split(":", -1);
		if (fields.length != 4) {
			return false;
		}
		try {
			if (isModern(encoded)) {
				if (!Integer.toString(ITERATIONS).equals(fields[1])) {
					return false;
				}
				final byte[] salt = Base64.getDecoder().decode(fields[2]);
				final byte[] expected = Base64.getDecoder().decode(fields[3]);
				if (salt.length != SALT_BYTES || expected.length != HASH_BYTES) {
					return false;
				}
				final byte[] actual = derive(password, salt);
				try {
					return MessageDigest.isEqual(expected, actual);
				}
				finally {
					Arrays.fill(actual, (byte) 0);
				}
			}
			if ("SHA-512".equals(fields[0]) || "SHA-256".equals(fields[0])) {
				final int iterations = Integer.parseInt(fields[1], 16);
				if (iterations >= 1 && iterations <= ITERATIONS) {
					return DefaultHash.verify(encoded, password);
				}
			}
			return false;
		}
		catch (IllegalArgumentException e) {
			return false;
		}
	}

	private static byte[] derive(String password, byte[] salt) {
		try {
			return PasswordKdf.deriveSha256(password, salt, ITERATIONS, HASH_BYTES);
		}
		catch (GeneralSecurityException e) {
			throw new IllegalStateException("Could not derive the login password hash", e);
		}
	}
}
