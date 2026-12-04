package ca.digitalcave.buddi.live.util;

import java.math.BigDecimal;
import javax.crypto.SecretKey;

import org.apache.commons.lang3.StringUtils;

import ca.digitalcave.buddi.live.model.User;
import ca.digitalcave.moss.crypto.Crypto;
import ca.digitalcave.moss.crypto.Crypto.Algorithm;
import ca.digitalcave.moss.crypto.Crypto.CryptoException;

public class CryptoUtil {
	
	public static BigDecimal decryptWrapperBigDecimal(String value, User user, boolean nullIsZero) throws CryptoException {
		value = decryptWrapper(value, user);

		if (StringUtils.isBlank(value)){
			if (nullIsZero) return BigDecimal.ZERO;
			else return null;
		}
		else {
			return new BigDecimal(value);
		}
	}

	public static BigDecimal decryptBudgetAmount(String storedAmount, User user) throws CryptoException {
		String amount = decryptWrapper(storedAmount, user);
		// Affected copies put an encrypted amount through the write path again.
		// Open one additional AES envelope only if the first unwrap succeeded.
		if (amount != null && !amount.equals(storedAmount)
				&& (Crypto.isAuthenticatedCiphertext(amount) || amount.startsWith(Algorithm.AES_128.id + ":")
						|| amount.startsWith(Algorithm.AES_256.id + ":"))) {
			amount = Crypto.decrypt(user.getDecryptedSecretKey(), amount);
		}
		return StringUtils.isBlank(amount) ? BigDecimal.ZERO : new BigDecimal(amount);
	}
	
	public static String decryptWrapper(String value, User user) throws CryptoException {
		if (StringUtils.isNotBlank(value) && user.isEncrypted()){
			final SecretKey key = user.getDecryptedSecretKey();
			try {
				return Crypto.decrypt(key, value);
			}
			catch (CryptoException e){
				if (Crypto.isAuthenticatedCiphertext(value)) {
					throw e;
				}
				//Especially when upgrading from previous encryption versions, there are some times
				// where we are expecting an encrypted value but it is actually not encrypted.  This
				// should not happen in normal operation.
				//An alternative to this would be to check each value before decrypting to see if it
				// is in the proper 'encryption-looking' format.  However, since this should be the
				// exception rather than the rule, and since we would have to check every single value,
				// it is easier and more efficient to just catch the exception from incorrect decrypting.
				return value;
			}
		}
		return value;
	}
}
