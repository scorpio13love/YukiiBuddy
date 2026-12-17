package dev.yukii.mobile;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class Access {
    private static final String ALIAS="yukii.device";
    final Endpoint endpoint;
    final String token;

    Access(Endpoint endpoint,String token) throws Exception {
        if(!token.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
        this.endpoint=endpoint;
        this.token=token;
    }
    private static SecretKey key() throws Exception {
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if(store.containsAlias(ALIAS)) return (SecretKey)store.getKey(ALIAS,null);
        KeyGenerator gen=KeyGenerator.getInstance("AES","AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
        return gen.generateKey();
    }
    void save(SharedPreferences prefs) throws Exception {
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        String data=new JSONObject().put("origin",endpoint.origin).put("pin",endpoint.pin).put("token",token).toString();
        byte[] encrypted=cipher.doFinal(data.getBytes(StandardCharsets.UTF_8));
        prefs.edit().putString("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
            .putString("device",Base64.encodeToString(encrypted,Base64.NO_WRAP)).apply();
    }
    static Access load(SharedPreferences prefs) {
        if(!prefs.contains("device"))return null;
        try {
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(prefs.getString("iv",""),0)));
            JSONObject data=new JSONObject(new String(cipher.doFinal(Base64.decode(prefs.getString("device",""),0)),StandardCharsets.UTF_8));
            return new Access(new Endpoint(data.getString("origin"),data.getString("pin")),data.getString("token"));
        }catch(Exception invalid){prefs.edit().clear().apply();return null;}
    }
}
