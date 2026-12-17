package dev.yukii.mobile;

import com.sun.net.httpserver.*;
import java.io.*;
import java.net.*;
import java.security.*;
import java.util.HexFormat;
import javax.net.ssl.*;

public final class EndpointTest {
    public static void main(String[] args) throws Exception {
        KeyStore store=KeyStore.getInstance("PKCS12");
        char[] password="fixture".toCharArray();
        try(InputStream in=new FileInputStream(args[0])){store.load(in,password);}
        KeyManagerFactory km=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        km.init(store,password);
        SSLContext ctx=SSLContext.getInstance("TLS");
        ctx.init(km.getKeyManagers(),null,null);
        HttpsServer server=HttpsServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.setHttpsConfigurator(new HttpsConfigurator(ctx));
        String origin="https://127.0.0.1:"+server.getAddress().getPort();
        String pin=HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(store.getCertificate("test").getEncoded()));
        String invite=origin+"/#0123456789abcdef0123";
        server.createContext("/session",ex->{
            ex.getResponseHeaders().set("Location",origin+"/turn");
            ex.sendResponseHeaders(302,-1);
            ex.close();
        });
        server.createContext("/turn",ex->{
            Headers h=ex.getRequestHeaders();
            boolean ok=origin.equals(h.getFirst("Origin"))&&"application/json".equals(h.getFirst("Content-Type"))
                &&("__Host-buddy="+"a".repeat(64)).equals(h.getFirst("Cookie"))&&"id:scope".equals(h.getFirst("x-buddy-binding"));
            ex.sendResponseHeaders(ok?200:400,-1);
            ex.close();
        });
        server.start();
        try {
            Endpoint endpoint=new Endpoint(invite+"."+pin);
            assert endpoint.open("/session","","").getResponseCode()==302;
            HttpsURLConnection post=endpoint.open("/turn","a".repeat(64),"id:scope");
            post.setFixedLengthStreamingMode(2);
            try(OutputStream out=post.getOutputStream()){out.write("{}".getBytes());}
            assert post.getResponseCode()==200;
            for(String bad:new String[]{invite,invite+"."+"0".repeat(64),invite.replace("127.0.0.1","localhost")+"."+pin}){
                try {new Endpoint(bad).open("/session","","").getResponseCode();throw new AssertionError();}
                catch(SSLException expected){}
            }
            for(String bad:new String[]{invite.replace("https","http"),invite.replace("127","user@127"),invite+".bad",invite.replace("/#","/x#")}){
                try {new Endpoint(bad);throw new AssertionError();}catch(IllegalArgumentException expected){}
            }
            for(String bad:new String[]{"//elsewhere","/events?after=5&work=1&next=1","/../turn"}){
                try {endpoint.open(bad,"","");throw new AssertionError();}catch(IllegalArgumentException expected){}
            }
            System.out.println("HTTPS, pin, hostname, redirects, scope and paths passed");
        }finally{server.stop(0);}
    }
}
