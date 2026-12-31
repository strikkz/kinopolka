package lt.strikkz.kinopolka;

import android.graphics.Bitmap;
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
 * Opens one film's page on kinopoisk.ru, as a browser would, and reads the description from it (assets/kp.js).
 * The page is hidden. If KinoPoisk asks to prove that the visitor is not a robot, the app never tries to pass
 * that by itself: it reports status 409, and the page is shown to the user when they ask for it.
 */
class KpPage {

    private static final long STEP = 400, HIDDEN_LIMIT = 20000, VISIBLE_LIMIT = 300000;

    private final MainActivity app;
    private final WebView page;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String script;
    private int request; // 0 when idle
    private int film;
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
        try {
            script = new String(MainActivity.readAll(app.getAssets().open("kp.js")), "UTF-8");
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    void load(int request, int film, boolean visible) {
        if (this.request != 0) finish(0, ""); // only the film opened last is loaded
        this.request = request;
        this.film = film;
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
        page.loadUrl("https://www.kinopoisk.ru/film/" + film + "/");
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
                page.evaluateJavascript(script + "(" + film + ")", new ValueCallback<String>() {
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
