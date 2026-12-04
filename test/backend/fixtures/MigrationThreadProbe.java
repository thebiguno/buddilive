import java.lang.ref.Reference;
import java.lang.reflect.Field;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import org.eclipse.jetty.ee10.webapp.WebAppContext;
import org.eclipse.jetty.server.Handler;
import org.eclipse.jetty.server.Request;
import org.eclipse.jetty.server.Response;
import org.eclipse.jetty.server.Server;
import org.eclipse.jetty.server.ServerConnector;
import org.eclipse.jetty.util.Callback;

class MigrationThreadProbe {
	public static void main(String[] args) throws Exception {
		final Server server = new Server();
		final ServerConnector connector = new ServerConnector(server);
		connector.setHost("127.0.0.1");
		server.addConnector(connector);

		final WebAppContext context = new WebAppContext();
		context.setWar(Path.of("WebContent").toUri().toString());
		context.setContextPath("/buddilive");
		context.setParentLoaderPriority(true);

		final CompletableFuture<Boolean> scopeRetained = new CompletableFuture<>();
		server.setHandler(new Handler.Wrapper(context) {
			@Override
			public boolean handle(Request request, Response response, Callback callback) throws Exception {
				final boolean handled = super.handle(request, response, callback);
				scopeRetained.complete(hasLiquibaseScope());
				return handled;
			}
		});

		try (HttpClient client = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NORMAL).build()) {
			server.start();
			final URI uri = URI.create("http://127.0.0.1:" + connector.getLocalPort() + "/buddilive/");
			final HttpRequest request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(20)).build();
			final HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
			if (response.statusCode() != 200 || !response.body().contains("<title>Buddi Live</title>")) {
				throw new AssertionError("Expected the Buddi Live home page, got HTTP " + response.statusCode());
			}
			if (scopeRetained.get(5, TimeUnit.SECONDS)) {
				throw new AssertionError("Liquibase left Scope$1 on the servlet thread after startup");
			}
		}
		finally {
			server.stop();
		}
	}

	private static boolean hasLiquibaseScope() throws ReflectiveOperationException {
		// Inspect the current thread without touching Liquibase or creating its scope.
		final Field locals = Thread.class.getDeclaredField("inheritableThreadLocals");
		locals.setAccessible(true);
		final Object map = locals.get(Thread.currentThread());
		if (map == null) {
			return false;
		}
		final Field table = map.getClass().getDeclaredField("table");
		table.setAccessible(true);
		for (Object entry : (Object[]) table.get(map)) {
			if (entry instanceof Reference<?> reference) {
				final Object key = reference.get();
				if (key != null && key.getClass().getName().equals("liquibase.Scope$1")) {
					return true;
				}
			}
		}
		return false;
	}
}
