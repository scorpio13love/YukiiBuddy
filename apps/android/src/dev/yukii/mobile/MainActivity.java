package dev.yukii.mobile;

import android.app.Activity;
import android.os.Bundle;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String ORIGIN="https://appassets.androidplatform.net/";
    private final ExecutorService pool=Executors.newFixedThreadPool(5);
    private final ConcurrentHashMap<Integer,Call> calls=new ConcurrentHashMap<>();
    private volatile Access access;
    private WebView web;

    @Override protected void onCreate(Bundle state){
        super.onCreate(state);
        web=new WebView(this);
        web.setOnApplyWindowInsetsListener((v,insets)->{
            if(android.os.Build.VERSION.SDK_INT>=35){
                android.graphics.Insets edges=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.ime());
                v.setPadding(edges.left,edges.top,edges.right,edges.bottom);
            }
            return insets;
        });
        setContentView(web);
        WebSettings settings=web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.setImportantForAutofill(WebView.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        settings.setJavaScriptEnabled(true);
        // Every request is answered locally below, including unknown routes.
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                String url=request.getUrl().toString();
                if(url.startsWith(ORIGIN)){
                    String name=url.substring(ORIGIN.length());
                    if(name.matches("index[.]html|phone[.]css|(transport|markdown|phone|session-stream)[.]js")){
                        String mime=name.endsWith("html")?"text/html":name.endsWith("css")?"text/css":"text/javascript";
                        try {
                            return new WebResourceResponse(mime,"utf-8",200,"OK",Collections.singletonMap("Content-Security-Policy",
                                "default-src 'self'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"),getAssets().open(name));
                        }catch(IOException ignored){}
                    }
                }
                return new WebResourceResponse("text/plain","utf-8",null);
            }
        });
        web.addJavascriptInterface(new Relay(),"AndroidRelay");
        pool.execute(()->{
            access=Access.load(getPreferences(0));
            runOnUiThread(()->{if(!isDestroyed())web.loadUrl(ORIGIN+"index.html");});
        });
    }

    public final class Relay {
        @JavascriptInterface public void request(int id,String path,String binding,String body){
            Call call=new Call(id,path,binding,body);
            calls.put(id,call);
            pool.execute(call);
        }
        @JavascriptInterface public void cancel(int id){
            Call call=calls.remove(id);
            if(call!=null)call.cancel();
        }
    }

    private final class Call implements Runnable {
        final int id;
        final String path,binding,body;
        volatile HttpsURLConnection connection;
        volatile boolean cancelled;
        Call(int id,String path,String binding,String body){
            this.id=id;this.path=path;this.binding=binding;this.body=body;
        }
        void cancel(){
            cancelled=true;
            HttpsURLConnection c=connection;
            if(c!=null)pool.execute(c::disconnect);
        }
        void deliver(int status,String chunk){
            // Only integers and Base64 cross into script. No raw server text or cookies.
            runOnUiThread(()->{
                if(!cancelled&&!isDestroyed())web.evaluateJavascript("receiveYukii("+id+","+status+",'"+chunk+"')",null);
            });
        }
        public void run(){
            try {
                if(cancelled)return;
                Access previous=access;
                boolean pair=path.equals("/pair");
                Endpoint endpoint;
                String data=body;
                if(pair){
                    JSONObject form=new JSONObject(body);
                    try{endpoint=new Endpoint(form.getString("code"));}
                    catch(Exception invalid){deliver(403,"");deliver(0,"");return;}
                    data=new JSONObject().put("name",form.getString("name")).put("code",endpoint.code).toString();
                }else{
                    if(previous==null){deliver(401,"");deliver(0,"");return;}
                    endpoint=previous.endpoint;
                }
                if(cancelled)return;
                connection=endpoint.open(path,pair?"":previous.token,binding);
                if(cancelled)return;
                if(connection.getDoOutput()){
                    byte[] bytes=data.getBytes(StandardCharsets.UTF_8);
                    connection.setFixedLengthStreamingMode(bytes.length);
                    try(OutputStream out=connection.getOutputStream()){out.write(bytes);}
                }
                int status=connection.getResponseCode();
                if(cancelled)return;
                if(pair&&status==200){
                    String header=connection.getHeaderField("Set-Cookie");
                    Matcher m=Pattern.compile("^__Host-buddy=([a-f0-9]{64});").matcher(header);
                    if(!m.find())throw new IOException();
                    Access next=new Access(new Endpoint(endpoint.origin,endpoint.pin),m.group(1));
                    next.save(getPreferences(0));
                    access=next;
                }else if(status==401&&path.equals("/session")&&access==previous){
                    getPreferences(0).edit().clear().apply();
                    access=null;
                }
                deliver(status,"");
                if(status==200){
                    try(InputStream in=connection.getInputStream()){
                        byte[] buf=new byte[16384];
                        int n;
                        while(!cancelled&&(n=in.read(buf))!=-1)
                            if(n>0)deliver(0,Base64.encodeToString(buf,0,n,Base64.NO_WRAP));
                    }
                }
                deliver(0,"");
            }catch(Exception error){deliver(-1,"");}
            finally{
                calls.remove(id);
                if(connection!=null)connection.disconnect();
            }
        }
    }
    @Override protected void onDestroy(){
        for(Call call:calls.values())call.cancel();
        pool.shutdown();
        web.removeJavascriptInterface("AndroidRelay");
        web.destroy();
        super.onDestroy();
    }
}
