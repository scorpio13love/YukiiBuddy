package dev.yukii.mobile;

import java.net.URI;
import java.net.URL;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.*;

final class Endpoint {
    final String origin, code, pin;
    private final SSLSocketFactory factory;

    Endpoint(String origin,String pin) throws Exception {
        this(new URI(origin),pin);
    }

    Endpoint(String invite) throws Exception {
        this(new URI(invite.trim()),null);
    }

    private Endpoint(URI uri,String storedPin) throws Exception {
        String fragment = uri.getRawFragment();
        if (!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getRawUserInfo()!=null ||
                uri.getRawQuery()!=null || !uri.getRawPath().matches("/?") || uri.getPort()>65535 ||
                uri.getPort()==0)throw new IllegalArgumentException();
        if(storedPin==null){
            if(fragment==null || !fragment.matches("[a-f0-9]{20}([.][a-f0-9]{64})?"))throw new IllegalArgumentException();
            code=fragment.substring(0,20);
            pin=fragment.length()==20 ? "" : fragment.substring(21);
        }else{
            if(fragment!=null || !storedPin.matches("([a-f0-9]{64})?"))throw new IllegalArgumentException();
            pin=storedPin;
            code=null;
        }
        origin = "https://" + uri.getHost() + (uri.getPort()<0 || uri.getPort()==443 ? "" : ":"+uri.getPort());
        if (pin.isEmpty()) {
            factory=null;
        } else {
            // Scope the QR fingerprint to this relay. Keep HTTPS hostname verification.
            byte[] expected = new byte[32];
            for(int i=0;i<32;i++) expected[i]=(byte)Integer.parseInt(pin.substring(i*2,i*2+2),16);
            SSLContext context=SSLContext.getInstance("TLS");
            context.init(null,new TrustManager[]{new X509TrustManager(){
                public void checkServerTrusted(X509Certificate[] chain,String auth) throws CertificateException {
                    if(chain==null || chain.length==0) throw new CertificateException();
                    chain[0].checkValidity();
                    try {
                        byte[] actual=MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                        if(!MessageDigest.isEqual(expected,actual)) throw new CertificateException();
                    } catch(java.security.NoSuchAlgorithmException e){throw new CertificateException(e);}
                }
                public void checkClientTrusted(X509Certificate[] chain,String auth) throws CertificateException {
                    throw new CertificateException();
                }
                public X509Certificate[] getAcceptedIssuers(){return new X509Certificate[0];}
            }},null);
            factory=context.getSocketFactory();
        }
    }

    HttpsURLConnection open(String path,String cookie,String binding) throws Exception {
        if(!path.matches("/(session|pair|new|sessions|turn|work|events[?]after=[0-9]{1,16}&work=1)") ||
            !binding.matches("[a-zA-Z0-9:_-]{0,160}") || !cookie.matches("([0-9a-f]{64})?"))
            throw new IllegalArgumentException();
        HttpsURLConnection c=(HttpsURLConnection)new URL(origin+path).openConnection();
        if(factory!=null)c.setSSLSocketFactory(factory);
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(10000);
        c.setReadTimeout(35000);
        if(!cookie.isEmpty())c.setRequestProperty("Cookie","__Host-buddy="+cookie);
        if(!binding.isEmpty())c.setRequestProperty("x-buddy-binding",binding);
        if(!path.equals("/session")&&!path.startsWith("/events?")){
            c.setDoOutput(true);
            c.setRequestMethod("POST");
            c.setRequestProperty("Origin",origin);
            c.setRequestProperty("Content-Type","application/json");
        }
        return c;
    }
}
