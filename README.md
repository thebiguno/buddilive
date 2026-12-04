# Buddi Live development

Use JDK 21 or newer and Apache Ant. Set `JAVA_HOME` to your JDK installation.
On a Homebrew machine with `openjdk` installed:

```sh
export JAVA_HOME="$(brew --prefix openjdk)/libexec/openjdk.jdk/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"
ant run
```

The local server uses `WebContent/WEB-INF/classes/config.properties` and listens at
http://localhost:8686/buddilive/. Configure the local database there before running.
See `doc/README PostgreSQL.txt` for PostgreSQL setup. Local configuration files are ignored by Git.

### Data-key wrapper rollout

Buddi writes new password-wrapped data keys with PBKDF2-HMAC-SHA256 (600,000
iterations) and AES-GCM. A legacy wrapper is upgraded on the first fully
authenticated read that needs the data key. Existing financial records keep
their data key and ciphertext.

For a staged deployment, set `encryption.keyWrapper.writeV2=false` in
`config.properties` until all instances can read the new format. Then remove
the setting or set it to `true`. Once a wrapper has been upgraded, older
Buddi builds cannot open it. Changing a password on the new build preserves
the new format even with migration disabled.

### Login sessions and redeploys

PostgreSQL stores session token hashes and encrypted session state. Fully
authenticated sessions, including encrypted accounts, survive a redeploy.
Existing in-memory sessions from before this change require one fresh sign-in.
An encrypted account whose 2FA sign-in is still in progress may also need to
restart sign-in after a deploy. Session storage contains no login password.

Before deploying, generate a 32-byte key with `openssl rand -base64 32` and
set `session.key` to that Base64 value in the environment's `config.properties`.
Alternatively, put the value in an external file and set `session.keyFile` to
its absolute path, or set `BUDDI_SESSION_KEY_FILE`. Use a separate key for
production and test, and keep each key stable through redeploys. When
`session.key` is bundled directly, protect the resulting WAR as a secret.

For active users, renewal rotates the browser token and restarts the rolling
one-hour expiry (or the rolling Remember Me expiry). Routine rotation allows
the previous token for up to five seconds so concurrent browser requests can
finish. Logout, password changes, and account deletion invalidate the session
in PostgreSQL. The configured sealing key protects both session state and the
data keys needed to reopen encrypted accounts. Keep it separate from database
backups. Clear the session table if restoring a backup should revoke sessions
issued before the restore.

### Login password hashes

New passwords use a versioned PBKDF2-HMAC-SHA256 hash with 600,000 iterations
and a random salt. Existing SHA-512 and SHA-256 hashes upgrade on successful
password login. A session records which stored credential it proved, so
ordinary authenticated requests check the current account and credential
without running PBKDF2 again. Password changes and resets revoke existing
sessions. Second-factor verification still applies.

Deploy the password-hash change across all instances together. Older Buddi
builds cannot verify passwords once their hashes have been upgraded.

### Financial-record encryption rollout

When account encryption is enabled, new or edited financial fields use
AES-GCM. Existing AES-CBC fields stay readable alongside them. Reading a
record does not rewrite it, and running a legacy schedule writes the new
transaction with GCM while keeping the existing schedule readable.

For a staged deployment, set `encryption.records.writeGcm=false` until
every instance has the new Buddi build and Moss Crypto JAR. Then remove the
setting or set it to `true`. Disabling GCM writes still permits GCM reads
with the new build. Older builds cannot read records written in GCM.

In Eclipse, select JDK 21 or newer, refresh the project after pulling library
changes, then use **Project → Clean** before launching `BuddiLiveStandalone`.
The embedded server now uses Jetty 12 with Jakarta Servlet 6.
The launcher uses parent-first class loading because Eclipse and Ant already
provide the application and Restlet libraries. Keep `WebContent/WEB-INF/classes`
on the launch classpath for translation resources; `.classpath` and `ant run`
include it. This prevents separate Restlet copies from causing a class-cast error.
The Moss Restlet library is used as a compiled JAR checked in at
`WebContent/WEB-INF/lib/moss-restlet-*.jar`. The JAR is produced from the sibling
`ca.digitalcave.moss.restlet` checkout (`ant jar` there) and copied into
`WebContent/WEB-INF/lib/`. It is packaged in each WAR. If an existing launch
configuration overrides the classpath, restore its defaults.

`ant jar` compiles the Java application. `ant war-all` also builds the React UI
and produces both deployment WARs; it requires Node.js 22.12+ and installed UI packages
(`npm ci` in `WebContent/react-ui`). Deploy the resulting WARs on Tomcat 10.1 or
newer using Java 21 or newer. The WAR migration step still converts legacy mail
libraries to Jakarta APIs.

## Java dependencies

JARs remain checked in so normal builds and Eclipse do not require Maven.
`tools/dependencies.xml` records the public dependency versions, verified against
Maven Central on November 18, 2026. With Maven 3.9+ installed, run:

```sh
ant update-dependencies
```

This resolves both application and embedded-server libraries, including transitive
dependencies, before replacing existing JARs. In particular, Liquibase 5.0.4 now
includes SnakeYAML and its other required runtime dependencies. The application
and embedded-server libraries remain separate so Jetty and servlet APIs are not
packaged in deployment WARs. If library filenames change, update `.classpath`
for Eclipse too.

Restlet is pinned to 2.6.1, the latest stable servlet-capable line. Restlet 2.7
removed servlet deployment. Commons Email uses its latest stable
1.x release. FileUpload uses the current Jakarta Servlet 6 milestone, 2.0.0-M5,
to avoid the deprecated request API in 1.x. Jackson uses the current 2.x line.
TOTP remains at its latest release, 1.7.1. Moss Common and Crypto remain private
JARs. Moss Restlet is a compiled JAR checked in at `WebContent/WEB-INF/lib/`.
The Tomcat migration tool remains at its current release, 1.0.13.

The frontend dependencies and npm lockfile were also refreshed, including React
19.3.1 and Vite 8.3.8. Vite uses its supported Rolldown configuration and automatic
module grouping. Forced size-based vendor splitting caused circular initialization
imports and a blank screen after login, so it has been removed. The large-bundle
warning is retained as a performance issue to address with deliberate lazy loading.

After building the frontend, `python3 tools/frontend-smoke-test.py` loads the actual
production bundles in isolated headless Chrome profiles and checks desktop and
mobile account-screen rendering for uncaught JavaScript errors. It uses an empty
account API fixture and does not access your account or database. Chrome is
discovered at its standard macOS path or on `PATH`; use `--chrome` or `CHROME_BIN`
to specify another Chrome/Chromium executable.

Known runtime warnings: Restlet 2.6 deprecates the servlet bridge as a class,
although it remains the final servlet-capable release. c3p0 0.15 also warns about
its default class-instantiation whitelist policy; no whitelist policy is changed
by this upgrade. These warnings do not prevent startup. Java compilation enables
deprecation diagnostics and currently reports no deprecated method calls.
