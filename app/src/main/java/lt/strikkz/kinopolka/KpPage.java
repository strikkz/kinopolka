package lt.strikkz.kinopolka;

import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.ValueCallback;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONTokener;

/**
 * Opens a page on kinopoisk.ru, as a browser would, and reads it: a film's page (assets/kp.js), its cast (assets/kpcast.js), its stills (assets/kpstills.js)
 * or a list of search results (assets/kpsearch.js).
 * The page is hidden. If KinoPoisk asks to prove that the visitor is not a robot, the app never tries to pass
 * that by itself: it reports status 409, and the page is shown to the user when they ask for it.
 */
class KpPage {

    private static final long STEP = 400, HIDDEN_LIMIT = 20000, VISIBLE_LIMIT = 300000;

    private final MainActivity app;
    private final WebView page;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String code; // what to run in the page
    private int request; // 0 when idle
    private boolean visible;
    private long until;

    KpPage(MainActivity app, FrameLayout root) {
        this.app = app;
        page = new WebView(app);
        page.setVisibility(View.INVISIBLE);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setDomStorageEnabled(true);
        page.getSettings().setUseWideViewPort(true);
        page.getSettings().setLoadWithOverviewMode(true);
        page.getSettings().setBuiltInZoomControls(true);
        page.getSettings().setDisplayZoomControls(false);
        // Same as "Desktop site" in Chrome: kp.js reads the desktop layout.
        page.getSettings().setUserAgentString(page.getSettings().getUserAgentString()
                .replaceFirst("\\(Linux; Android[^)]*\\)", "(X11; Linux x86_64)").replace(" Mobile ", " "));
        page.setWebViewClient(new WebViewClient() {
            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return !url.startsWith("https://"); // no jumps to other apps
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap icon) {
                if (request != 0 && !visible && url.contains("showcaptcha")) finish(409, "");
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (request != 0 && r.isForMainFrame() && r.getUrl().toString().startsWith("https://")) finish(0, "");
            }
        });
        root.addView(page, 0);
    }

    private String script(String name) {
        try {
            return new String(MainActivity.readAll(app.getAssets().open(name)), "UTF-8");
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    void film(int request, int film, boolean visible) {
        load(request, "https://www.kinopoisk.ru/film/" + film + "/", script("kp.js") + "(" + film + ")", visible);
    }

    void stills(int request, int film) {
        load(request, "https://www.kinopoisk.ru/film/" + film + "/stills/", script("kpstills.js") + "(" + film + ")", false);
    }

    void cast(int request, int film) {
        load(request, "https://www.kinopoisk.ru/film/" + film + "/cast/who_is/actor/", script("kpcast.js") + "(" + film + ")", false);
    }

    void search(int request, String query, boolean visible) {
        load(request, "https://www.kinopoisk.ru/index.php?kp_query=" + Uri.encode(query), script("kpsearch.js"), visible);
    }

    private void load(int request, String url, String code, boolean visible) {
        if (this.request != 0) finish(0, ""); // only the page asked for last is loaded
        this.request = request;
        this.code = code;
        this.visible = visible;
        until = System.currentTimeMillis() + (visible ? VISIBLE_LIMIT : HIDDEN_LIMIT);
        page.getSettings().setBlockNetworkImage(!visible); // only the text is needed
        if (visible) {
            FrameLayout.LayoutParams place = (FrameLayout.LayoutParams) page.getLayoutParams();
            place.setMargins(0, app.topInset, 0, app.bottomInset);
            page.setLayoutParams(place);
            page.setVisibility(View.VISIBLE);
            page.bringToFront();
            page.requestFocus();
        }
        page.loadUrl(url);
        next(request);
    }

    private void next(final int id) {
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (request != id) return;
                String url = page.getUrl();
                if (!visible && url != null && url.contains("showcaptcha")) {
                    finish(409, "");
                    return;
                }
                if (System.currentTimeMillis() > until) {
                    finish(504, "");
                    return;
                }
                page.evaluateJavascript(code, new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String json) {
                        if (request != id) return;
                        Object value = null;
                        try {
                            value = new JSONTokener(json).nextValue();
                        } catch (Exception ignored) {
                            // not ready yet
                        }
                        if (value instanceof String) finish(200, (String) value);
                        else next(id);
                    }
                });
            }
        }, STEP);
    }

    private void finish(int status, String text) {
        int id = request;
        request = 0;
        visible = false;
        page.setVisibility(View.INVISIBLE);
        page.stopLoading();
        page.loadUrl("about:blank");
        app.answer(id, status, text);
    }

    boolean closeIfVisible() {
        if (!visible) return false;
        finish(409, "");
        return true;
    }

    void destroy() {
        handler.removeCallbacksAndMessages(null);
        page.destroy();
    }
}
