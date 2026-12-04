package ca.digitalcave.buddi.live.db;

import org.apache.ibatis.annotations.Param;

public interface LoginSessions {
	LoginSession find(@Param("hash") String hash);
	int insert(@Param("id") String id, @Param("userId") int userId, @Param("hash") String hash,
			@Param("auth") String auth, @Param("key") String key, @Param("age") int age);
	int rotate(@Param("id") String id, @Param("oldHash") String oldHash, @Param("newHash") String newHash,
			@Param("auth") String auth, @Param("key") String key, @Param("age") int age, @Param("overlap") boolean overlap);
	int updateAuth(@Param("id") String id, @Param("hash") String hash, @Param("auth") String auth);
	int updateDataKey(@Param("userId") int userId, @Param("key") String key);
	int delete(@Param("id") String id);
	int deleteForUser(@Param("userId") int userId);
	int deleteExpired();
}
