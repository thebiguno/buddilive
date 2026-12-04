package ca.digitalcave.buddi.live.security;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Properties;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class SessionSealer {
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();
	private static final Base64.Decoder DECODER = Base64.getUrlDecoder();
	private final SecretKey key;

	SessionSealer(Properties config) throws IOException {
		try {
			String file = System.getenv("BUDDI_SESSION_KEY_FILE");
			if (file == null || file.isBlank()) {
				file = config.getProperty("session.keyFile");
			}
			final String encoded = file == null || file.isBlank() ? config.getProperty("session.key") : Files.readString(Path.of(file));
			if (encoded == null || encoded.isBlank()) {
				throw new IOException("Configure session.key or session.keyFile before starting Buddi.");
			}
			final byte[] bytes = Base64.getDecoder().decode(encoded.strip());
			try {
				if (bytes.length != 32) {
					throw new IOException("The session sealing key must contain 32 Base64-encoded bytes.");
				}
				key = new SecretKeySpec(bytes, "AES");
			}
			finally {
				Arrays.fill(bytes, (byte) 0);
			}
		}
		catch (IllegalArgumentException e) {
			throw new IOException("Invalid Base64 session sealing key or key file path.");
		}
	}

	static String newToken() {
		final byte[] bytes = new byte[32];
		RANDOM.nextBytes(bytes);
		return ENCODER.encodeToString(bytes);
	}

	static String hash(String value) {
		try {
			return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
		}
		catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}

	String seal(String context, String value) throws GeneralSecurityException {
		final byte[] nonce = new byte[12];
		RANDOM.nextBytes(nonce);
		return ENCODER.encodeToString(nonce) + "." + ENCODER.encodeToString(
				cipher(Cipher.ENCRYPT_MODE, context, nonce).doFinal(value.getBytes(StandardCharsets.UTF_8)));
	}

	String open(String context, String sealed) throws GeneralSecurityException {
		try {
			final int dot = sealed.indexOf('.');
			if (dot < 0) {
				throw new GeneralSecurityException("Invalid sealed session state");
			}
			final byte[] nonce = DECODER.decode(sealed.substring(0, dot));
			if (nonce.length != 12) {
				throw new GeneralSecurityException("Invalid session nonce");
			}
			return new String(cipher(Cipher.DECRYPT_MODE, context, nonce).doFinal(DECODER.decode(sealed.substring(dot + 1))),
					StandardCharsets.UTF_8);
		}
		catch (IllegalArgumentException e) {
			throw new GeneralSecurityException("Invalid sealed session state", e);
		}
	}

	private Cipher cipher(int mode, String context, byte[] nonce) throws GeneralSecurityException {
		final Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
		cipher.init(mode, key, new GCMParameterSpec(128, nonce));
		cipher.updateAAD(context.getBytes(StandardCharsets.UTF_8));
		return cipher;
	}
}
