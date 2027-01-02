package lt.strikkz.kinopolka;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.AtomicFile;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Shows the UI from assets/index.html and gives it what a web page cannot do by itself:
 * requests to the film database, storage, file export/import and installing updates.
 */
public class MainActivity extends Activity {

    private static final String API = "https://kinopoiskapiunofficial.tech";
    private static final String REPO = "strikkz/kinopolka";
    private static final int EXPORT = 1, IMPORT = 2;

    private final ExecutorService io = Executors.newCachedThreadPool();
    private WebView web;
    private SharedPreferences prefs;
    private AtomicFile data;
    private int fileRequest;
    private String exportText;
    private FrameLayout root;
    private KpPage kp;
    volatile int topInset, bottomInset; // system bars, in pixels

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("settings", MODE_PRIVATE);
        data = new AtomicFile(new File(getFilesDir(), "films.json"));

        int bg = Color.rgb(0xf3, 0xf8, 0xf9);
        web = new WebView(this);
        web.setBackgroundColor(bg);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        // Only posters go through the WebView itself, so saved films keep them without internet.
        s.setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return true; // the UI never leaves its own page
            }
        });

        root = new FrameLayout(this);
        root.setBackgroundColor(bg);
        root.addView(web);
        // Dark icons in the system bars (8192 and 16 are the "light status bar" and "light navigation bar" flags).
        root.setSystemUiVisibility(8192 | 16);
        // Android 15+ draws under the system bars: the page moves its panels away from them by itself.
        // The keyboard makes the page smaller.
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            @SuppressWarnings("deprecation")
            public WindowInsets onApplyWindowInsets(View v, WindowInsets in) {
                int bottom = in.getSystemWindowInsetBottom();
                boolean keyboard = bottom > in.getStableInsetBottom();
                v.setPadding(in.getSystemWindowInsetLeft(), 0, in.getSystemWindowInsetRight(), keyboard ? bottom : 0);
                topInset = in.getSystemWindowInsetTop();
                bottomInset = keyboard ? 0 : bottom;
                js("window.setInsets && setInsets(" + insetsText() + ")");
                return in.consumeSystemWindowInsets();
            }
        });
        setContentView(root);
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (kp != null && kp.closeIfVisible()) return;
        web.evaluateJavascript("onBack()", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) finish();
            }
        });
    }

    @Override
    protected void onDestroy() {
        io.shutdown();
        if (kp != null) kp.destroy();
        web.destroy();
        super.onDestroy();
    }

    private String insetsText() {
        float density = getResources().getDisplayMetrics().density;
        return Math.round(topInset / density) + "," + Math.round(bottomInset / density);
    }

    /** Sends the answer for request `id` back to app.js. */
    void answer(final int id, final int status, final String body) {
        js("onNative(" + id + "," + status + "," + JSONObject.quote(body == null ? "" : body) + ")");
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (!isDestroyed()) web.evaluateJavascript(code, null);
            }
        });
    }

    private static HttpURLConnection connect(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(12000);
        c.setReadTimeout(20000);
        return c;
    }

    static byte[] readAll(InputStream in) throws IOException {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    /** GET in the background; status 0 means no connection. */
    private void get(final int id, final String url, final String key) {
        io.execute(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection c = null;
                int status = 0;
                String body = "";
                try {
                    c = connect(url);
                    c.setRequestProperty("Accept", "application/json, */*;q=0.5");
                    // Wikimedia asks every app to say who it is.
                    c.setRequestProperty("User-Agent", "Kinopolka/" + info().versionName + " (https://github.com/" + REPO + ")");
                    if (key != null) c.setRequestProperty("X-API-KEY", key);
                    int code = c.getResponseCode();
                    if (code == 200) body = new String(readAll(c.getInputStream()), "UTF-8");
                    status = code;
                } catch (Exception e) {
                    status = 0;
                } finally {
                    if (c != null) c.disconnect();
                }
                answer(id, status, body);
            }
        });
    }

    @Override
    protected void onActivityResult(int request, int result, final Intent intent) {
        final Uri uri = result == RESULT_OK && intent != null ? intent.getData() : null;
        final int id = fileRequest;
        if (uri == null) {
            answer(id, 0, "");
            return;
        }
        final boolean export = request == EXPORT;
        final String text = exportText;
        exportText = null;
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    if (export) {
                        if (text == null) throw new IOException("nothing to write");
                        OutputStream out = getContentResolver().openOutputStream(uri);
                        try {
                            out.write(text.getBytes("UTF-8"));
                        } finally {
                            out.close();
                        }
                        answer(id, 200, "");
                    } else {
                        answer(id, 200, new String(readAll(getContentResolver().openInputStream(uri)), "UTF-8"));
                    }
                } catch (Exception e) {
                    answer(id, 500, "");
                }
            }
        });
    }

    @SuppressWarnings("deprecation")
    private PackageInfo info() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    /** Methods visible to app.js as `Native`. They run on a background thread. */
    private class Bridge {

        @JavascriptInterface
        public synchronized String load() {
            try {
                String text = new String(data.readFully(), "UTF-8");
                try {
                    new JSONObject(text).getJSONArray("films");
                } catch (Exception broken) {
                    // Never overwrite an unreadable list: put it aside first.
                    FileOutputStream copy = new FileOutputStream(new File(getFilesDir(), "films-damaged-" + System.currentTimeMillis() + ".json"));
                    copy.write(text.getBytes("UTF-8"));
                    copy.close();
                }
                return text;
            } catch (IOException e) {
                return ""; // first start
            }
        }

        @JavascriptInterface
        public synchronized boolean save(String text) {
            FileOutputStream out = null;
            try {
                out = data.startWrite();
                out.write(text.getBytes("UTF-8"));
                data.finishWrite(out);
                return true;
            } catch (IOException e) {
                if (out != null) data.failWrite(out);
                return false;
            }
        }

        @JavascriptInterface
        public String insets() {
            return insetsText();
        }

        /** Address of the 600x900 poster: KinoPoisk's short poster address leads to a 360-pixel one next to it. */
        @JavascriptInterface
        public void bigPoster(final int id, final int film) {
            io.execute(new Runnable() {
                @Override
                public void run() {
                    HttpURLConnection c = null;
                    String url = "";
                    try {
                        c = connect("https://st.kp.yandex.net/images/film_iphone/iphone360_" + film + ".jpg");
                        c.setRequestMethod("HEAD");
                        if (c.getResponseCode() == 200) url = c.getURL().toString();
                    } catch (Exception ignored) {
                        // the small poster stays
                    } finally {
                        if (c != null) c.disconnect();
                    }
                    boolean known = url.matches("https://avatars\\.mds\\.yandex\\.net/get-kinopoisk-image/[\\w/-]+/360");
                    answer(id, known ? 200 : 404, known ? url.substring(0, url.length() - 3) + "600x900" : "");
                }
            });
        }

        @JavascriptInterface
        public boolean hasKey() {
            return !prefs.getString("key", "").isEmpty();
        }

        @JavascriptInterface
        public void setKey(String key) {
            prefs.edit().putString("key", key).commit();
        }

        @JavascriptInterface
        public void api(int id, String path) {
            if (path.startsWith("/api/")) get(id, API + path, prefs.getString("key", ""));
            else answer(id, 404, "");
        }

        /** Open sources that need no key: search and texts from Wikimedia, ratings from KinoPoisk. */
        @JavascriptInterface
        public void fetch(int id, String url) {
            if (url.startsWith("https://www.wikidata.org/w/api.php?") || url.matches("https://(ru|en)\\.wikipedia\\.org/w/api\\.php\\?.*")
                    || url.matches("https://rating\\.kinopoisk\\.ru/\\d+\\.xml")) get(id, url, null);
            else answer(id, 404, "");
        }

        /** Description from the film's page on kinopoisk.ru; `visible` shows the page, so the user can pass its check. */
        @JavascriptInterface
        public void kpText(final int id, final int film, final boolean visible) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (isDestroyed()) return;
                    if (kp == null) kp = new KpPage(MainActivity.this, root);
                    kp.film(id, film, visible);
                }
            });
        }

        /** Who played whom, from the film's page with the cast on kinopoisk.ru. */
        @JavascriptInterface
        public void kpCast(final int id, final int film) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (isDestroyed()) return;
                    if (kp == null) kp = new KpPage(MainActivity.this, root);
                    kp.cast(id, film);
                }
            });
        }

        /** Stills from the film's page with pictures on kinopoisk.ru. */
        @JavascriptInterface
        public void kpStills(final int id, final int film) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (isDestroyed()) return;
                    if (kp == null) kp = new KpPage(MainActivity.this, root);
                    kp.stills(id, film);
                }
            });
        }

        /** KinoPoisk's own search, for titles that the open sources do not have. */
        @JavascriptInterface
        public void kpSearch(final int id, final String query, final boolean visible) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (isDestroyed()) return;
                    if (kp == null) kp = new KpPage(MainActivity.this, root);
                    kp.search(id, query, visible);
                }
            });
        }

        @JavascriptInterface
        public void checkKey(int id, String key) {
            if (key.matches("[\\x21-\\x7e]{1,200}")) get(id, API + "/api/v2.2/films/301", key);
            else answer(id, 401, "");
        }

        @JavascriptInterface
        public String version() {
            return info().versionName;
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public int versionCode() {
            return info().versionCode;
        }

        @JavascriptInterface
        public void open(String url) {
            if (!url.startsWith("https://")) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception ignored) {
                // no browser on the phone
            }
        }

        @JavascriptInterface
        public void exportFile(int id, String text) {
            exportText = text;
            pickFile(id, EXPORT, new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .setType("application/json").putExtra(Intent.EXTRA_TITLE, "kinopolka.json"));
        }

        @JavascriptInterface
        public void importFile(int id) {
            pickFile(id, IMPORT, new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*"));
        }

        private void pickFile(int id, int request, Intent intent) {
            fileRequest = id;
            try {
                startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), request);
            } catch (Exception e) {
                answer(id, 500, "");
            }
        }

        @JavascriptInterface
        public void releases(int id) {
            get(id, "https://api.github.com/repos/" + REPO + "/releases?per_page=20", null);
        }

        /** Downloads an APK from this app's own Releases page and opens Android's installer. */
        @JavascriptInterface
        public void install(final int id, final String url) {
            if (!url.startsWith("https://github.com/" + REPO + "/releases/download/")) {
                answer(id, 403, "");
                return;
            }
            io.execute(new Runnable() {
                @Override
                public void run() {
                    HttpURLConnection c = null;
                    try {
                        c = connect(url);
                        if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
                        long total = c.getContentLength(), done = 0;
                        int shown = -1;
                        InputStream in = c.getInputStream();
                        FileOutputStream out = new FileOutputStream(ApkProvider.file(MainActivity.this));
                        try {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                out.write(buf, 0, n);
                                done += n;
                                int percent = total > 0 ? (int) (done * 100 / total) : 0;
                                if (percent != shown) js("onProgress(" + (shown = percent) + ")");
                            }
                        } finally {
                            out.close();
                            in.close();
                        }
                        if (total > 0 && done != total) throw new IOException("incomplete");
                        startActivity(new Intent(Intent.ACTION_VIEW)
                                .setDataAndType(ApkProvider.uri(MainActivity.this), ApkProvider.TYPE)
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                        answer(id, 200, "");
                    } catch (Exception e) {
                        answer(id, 500, "");
                    } finally {
                        if (c != null) c.disconnect();
                    }
                }
            });
        }
    }
}
