import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;

// Use the same PKCS#12 provider as hap-sign-tool. Do not parse localized keytool output,
// expose passwords in argv, or export a private key. stdout is a private reply to the manager.
final class HarmonyKey {
    public static void main(String[] args) throws Exception {
        var fields = Files.readAllLines(Path.of("key-input"), StandardCharsets.UTF_8);
        var store = KeyStore.getInstance("PKCS12");
        try (var file = Files.newInputStream(Path.of("release.p12"))) {
            // A null password would skip integrity checks. An empty password does not.
            store.load(file, fields.get(0).toCharArray());
        } catch (IOException e) {
            System.out.println(e.getCause() instanceof UnrecoverableKeyException ? "store" : "invalid");
            return;
        }
        var expected = Base64.getDecoder().decode(fields.get(3));
        var matches = new ArrayList<String>();
        for (String name : Collections.list(store.aliases())) {
            if (!store.entryInstanceOf(name, KeyStore.PrivateKeyEntry.class)) continue;
            var cert = store.getCertificate(name);
            if (cert != null && Arrays.equals(expected, cert.getPublicKey().getEncoded())) {
                matches.add(name);
            }
        }
        if (matches.isEmpty()) {
            System.out.println("mismatch");
            return;
        }
        String alias = fields.get(2);
        if (alias.isEmpty() && matches.size() == 1) alias = matches.get(0);
        if (alias.isEmpty() || !matches.contains(alias)) {
            System.out.println("alias");
            return;
        }
        try {
            if (store.getKey(alias, fields.get(1).toCharArray()) == null) {
                System.out.println("invalid");
                return;
            }
        } catch (UnrecoverableKeyException e) {
            System.out.println("key");
            return;
        }
        System.out.println("ok:" + Base64.getEncoder().encodeToString(alias.getBytes(StandardCharsets.UTF_8)));
    }
}
