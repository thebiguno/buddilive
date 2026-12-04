package ca.digitalcave.buddi.live.db;

public record LoginSession(String id, int userId, String tokenHash, String authState,
		String dataKey, boolean renewalDue, boolean currentToken) {
}
