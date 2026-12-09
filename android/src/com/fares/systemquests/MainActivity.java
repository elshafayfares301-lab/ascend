package com.fares.systemquests;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.net.Uri;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebView;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;

public class MainActivity extends Activity {

    private WebView web;
    /** the alarm whose custom tone the file picker is choosing for */
    private String pendingToneAlarm = "";
    private static final int REQ_TONE = 4321;
    private LocalServer server;


    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String url = null;
        boolean viaServer = false;
        try {
            final AssetManager am = getAssets();
            server = new LocalServer(new LocalServer.AssetSource() {
                public InputStream open(String name) throws IOException { return am.open(name); }
            });
            server.start();
            url = "http://127.0.0.1:" + server.getPort() + "/index.html";
            viaServer = true;
        } catch (IOException e) {
            server = null;
            url = "file:///android_asset/index.html";
        }

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(!viaServer);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(false);
        s.setLoadWithOverviewMode(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setBackgroundColor(Color.parseColor("#03070d"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(Color.parseColor("#03070d"));
            getWindow().setNavigationBarColor(Color.parseColor("#03070d"));
        }

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        createChannel();
        askForNotifications();

        setContentView(web);
        web.loadUrl(url);

        ReminderScheduler.rescheduleAll(this);
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            // same channel the alarm posts to, made in one place, and the old one removed here too
            ReminderReceiver.ensureChannel(this, nm);
        }
    }

    private void askForNotifications() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 101);
            }
        }
    }

    private static String readFile(java.io.File f) {
        if (f == null || !f.exists()) return null;
        java.io.FileInputStream in = null;
        try {
            in = new java.io.FileInputStream(f);
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return new String(bo.toByteArray(), "UTF-8");
        } catch (Exception e) {
            return null;
        } finally {
            if (in != null) { try { in.close(); } catch (Exception ignored) { } }
        }
    }

    private static void writeFile(java.io.File f, String text) throws java.io.IOException {
        java.io.FileOutputStream out = new java.io.FileOutputStream(f);
        try {
            out.write(text.getBytes("UTF-8"));
            out.flush();
            out.getFD().sync();
        } finally {
            out.close();
        }
    }

    /** The small surface the web app talks to. */
    private class Bridge {
        @JavascriptInterface
        public void sync(final String json) {
            runOnUiThread(new Runnable() {
                public void run() { ReminderScheduler.applyAll(MainActivity.this, json); }
            });
        }

        @JavascriptInterface
        public void testReminder(final int seconds) {
            runOnUiThread(new Runnable() {
                public void run() {
                    askForNotifications();
                    ReminderScheduler.testIn(MainActivity.this, seconds);
                }
            });
        }

        /** "none", "pending" or "ringing": whether the test reminder still exists on the Android side */
        /* ---- alarm tones ---- */

        /** play one tone once so he can hear it before choosing */
        @JavascriptInterface
        public void previewTone(final String tone, final String alarmId) {
            runOnUiThread(new Runnable() {
                public void run() { TonePlayer.play(MainActivity.this, tone, alarmId == null ? "" : alarmId); }
            });
        }

        @JavascriptInterface
        public void stopPreview() {
            runOnUiThread(new Runnable() { public void run() { TonePlayer.stop(); } });
        }

        /** the sounds he added from his phone: id, name, and whether the file still plays */
        @JavascriptInterface
        public String toneList() {
            return ToneLibrary.list(MainActivity.this);
        }

        /** pick any audio file on his own phone; the app copies it in and keeps it */
        @JavascriptInterface
        public void addTone() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        i.addCategory(Intent.CATEGORY_OPENABLE);
                        i.setType("audio/*");
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivityForResult(i, REQ_TONE);
                    } catch (Exception e) { /* no file picker on this phone */ }
                }
            });
        }

        @JavascriptInterface
        public void removeTone(final String id) {
            if (id == null || id.length() == 0) return;
            runOnUiThread(new Runnable() {
                public void run() { ToneLibrary.remove(MainActivity.this, id); }
            });
        }

        /* ---- Do Not Disturb: his choice, never forced ---- */

        @JavascriptInterface
        public void setAlarmDnd(boolean on) {
            getSharedPreferences(AlarmStore.PREFS, MODE_PRIVATE).edit().putBoolean("alarm_dnd", on).apply();
            if (!on) return;
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                        // bypassing Do Not Disturb needs a special access only he can grant
                        if (nm != null && !nm.isNotificationPolicyAccessGranted()) {
                            startActivity(new Intent(android.provider.Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS));
                        }
                    } catch (Exception e) { /* he can turn it on from Android settings */ }
                }
            });
        }

        /** "on|granted" */
        @JavascriptInterface
        public String alarmDndState() {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                boolean on = getSharedPreferences(AlarmStore.PREFS, MODE_PRIVATE).getBoolean("alarm_dnd", false);
                boolean granted = nm != null && nm.isNotificationPolicyAccessGranted();
                return (on ? "1" : "0") + "|" + (granted ? "1" : "0");
            } catch (Exception e) { return "0|0"; }
        }

        /* ---- wake-up alarms ---- */

        @JavascriptInterface
        public void alarmsSync(final String json) {
            runOnUiThread(new Runnable() {
                public void run() { AlarmScheduler.applyAll(MainActivity.this, json); }
            });
        }

        /** the alarms that belong to schedule slots: armed the same way, listed nowhere */
        @JavascriptInterface
        public void slotAlarmsSync(final String json) {
            runOnUiThread(new Runnable() {
                public void run() { AlarmScheduler.applySlots(MainActivity.this, json); }
            });
        }

        /** "armed|nextAt" for the alarm list header */
        @JavascriptInterface
        public String alarmsInfo() {
            try { return AlarmScheduler.info(MainActivity.this); } catch (Exception e) { return "0|0"; }
        }

        /** "exact|fullscreen|battery": the three things that can stop an alarm from ringing */
        @JavascriptInterface
        public String alarmPerms() {
            String exact = "1", full = "1", batt = "0";
            try {
                AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
                if (Build.VERSION.SDK_INT >= 31 && am != null) exact = am.canScheduleExactAlarms() ? "1" : "0";
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (Build.VERSION.SDK_INT >= 34 && nm != null) {
                    // the API is 34 only, and this build compiles against 33, so ask it by name
                    try {
                        Object r = nm.getClass().getMethod("canUseFullScreenIntent").invoke(nm);
                        full = Boolean.TRUE.equals(r) ? "1" : "0";
                    } catch (Exception e) { full = "1"; }
                }
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                if (pm != null) batt = pm.isIgnoringBatteryOptimizations(getPackageName()) ? "1" : "0";
            } catch (Exception e) { /* report the defaults */ }
            return exact + "|" + full + "|" + batt;
        }

        @JavascriptInterface
        public void openExactAlarmSettings() {
            if (Build.VERSION.SDK_INT < 31) return;
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                android.net.Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) { openAppDetails(); }
                }
            });
        }

        @JavascriptInterface
        public void openFullScreenSettings() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        if (Build.VERSION.SDK_INT >= 34) {
                            startActivity(new Intent("android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT",
                                    android.net.Uri.parse("package:" + getPackageName())));
                        } else openAppDetails();
                    } catch (Exception e) { openAppDetails(); }
                }
            });
        }

        /** ring in a minute or so, so he can prove the whole thing on his own phone */
        @JavascriptInterface
        public void testAlarm(final int seconds) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        AlarmScheduler.snooze(MainActivity.this, "test", "اختبار المنبه", Math.max(1, seconds / 60), 1, "t1");
                    } catch (Exception e) { /* nothing to do */ }
                }
            });
        }

        private void openAppDetails() {
            try {
                Intent i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        android.net.Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Exception e) { /* give up quietly */ }
        }

        @JavascriptInterface
        public String testState() {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null && Build.VERSION.SDK_INT >= 23) {
                    android.service.notification.StatusBarNotification[] live = nm.getActiveNotifications();
                    for (int i = 0; i < live.length; i++) {
                        if (live[i].getId() == "test-reminder".hashCode()) return "ringing";
                    }
                }
                int flags = PendingIntent.FLAG_NO_CREATE;
                if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                PendingIntent pi = PendingIntent.getBroadcast(MainActivity.this, "test-reminder".hashCode(),
                        new Intent(MainActivity.this, ReminderReceiver.class), flags);
                return pi != null ? "pending" : "none";
            } catch (Exception e) {
                return "none";
            }
        }

        @JavascriptInterface
        public void cancelTest() {
            runOnUiThread(new Runnable() {
                public void run() { ReminderScheduler.cancelTest(MainActivity.this); }
            });
        }

        @JavascriptInterface
        public void requestNotifications() {
            runOnUiThread(new Runnable() {
                public void run() { askForNotifications(); }
            });
        }

        /** "on" only when the permission, the app switch and the channel are all live */
        @JavascriptInterface
        public String notificationState() {
            try {
                boolean perm = Build.VERSION.SDK_INT < 33
                        || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                boolean enabled = nm != null && nm.areNotificationsEnabled();
                boolean chan = true;
                if (Build.VERSION.SDK_INT >= 26 && nm != null) {
                    NotificationChannel ch = nm.getNotificationChannel(ReminderReceiver.CHANNEL_ID);
                    chan = ch != null && ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
                }
                return (perm && enabled && chan) ? "on" : "off";
            } catch (Exception e) {
                return "on";
            }
        }

        @JavascriptInterface
        public String scheduledInfo() {
            try {
                return ReminderScheduler.info(MainActivity.this);
            } catch (Exception e) {
                return "0|0";
            }
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                        i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                        startActivity(i);
                    } catch (Exception e) {
                        try {
                            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                            i.setData(Uri.parse("package:" + getPackageName()));
                            startActivity(i);
                        } catch (Exception ignored) { }
                    }
                }
            });
        }

        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                        i.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(i);
                    } catch (Exception e) {
                        try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
                        catch (Exception ignored) { }
                    }
                }
            });
        }

        /** the durable copy of the app state, kept in the app's private files dir */
        @JavascriptInterface
        public String loadState() {
            String main = readFile(new java.io.File(getFilesDir(), "app-state.json"));
            if (main != null && main.length() > 1) return main;
            String bak = readFile(new java.io.File(getFilesDir(), "app-state.bak.json"));
            return bak == null ? "" : bak;
        }

        @JavascriptInterface
        public void saveState(final String json) {
            if (json == null || json.length() < 2) return;
            java.io.File dst = new java.io.File(getFilesDir(), "app-state.json");
            java.io.File bak = new java.io.File(getFilesDir(), "app-state.bak.json");
            java.io.File tmp = new java.io.File(getFilesDir(), "app-state.json.tmp");
            java.io.FileOutputStream out = null;
            try {
                out = new java.io.FileOutputStream(tmp);
                out.write(json.getBytes("UTF-8"));
                out.flush();
                out.getFD().sync();
                out.close();
                out = null;
                // keep the previous good copy before replacing it
                if (dst.exists()) {
                    String prev = readFile(dst);
                    if (prev != null && prev.length() > 1) writeFile(bak, prev);
                }
                if (!tmp.renameTo(dst)) {
                    writeFile(dst, json);
                    tmp.delete();
                }
            } catch (Exception e) {
                if (out != null) { try { out.close(); } catch (Exception ignored) { } }
                try { writeFile(dst, json); } catch (Exception ignored) { }
            }
        }

        public String platform() { return "android"; }

        /* ---- updates: check, fetch, verify, hand to the installer ---- */

        /** what the updates screen reads on open; never hits the network itself */
        @JavascriptInterface
        public String updateState() {
            return UpdateChecker.check(MainActivity.this, false).toString();
        }

        /** the check runs off the ui thread; the answer comes back on window.sysUpdate */
        @JavascriptInterface
        public void updateCheck(final boolean force) {
            new Thread(new Runnable() {
                public void run() {
                    org.json.JSONObject st = UpdateChecker.check(MainActivity.this, force);
                    try {
                        if ("available".equals(st.optString("state"))) {
                            UpdateChecker.notifyAvailable(MainActivity.this, st.optInt("versionCode", 0), st.optString("notesAr", ""));
                        }
                    } catch (Exception e) { }
                    toPage("window.sysUpdate && window.sysUpdate(" + jsStr(st.toString()) + ")");
                }
            }).start();
        }

        /** download into app storage, hashing as it goes; progress goes to window.sysUpdateProgress */
        @JavascriptInterface
        public void updateDownload() {
            new Thread(new Runnable() {
                public void run() {
                    org.json.JSONObject out = new org.json.JSONObject();
                    try {
                        org.json.JSONObject m = UpdateChecker.cached(MainActivity.this);
                        if (m == null) {
                            out.put("state", "failed");
                        } else {
                            toPage("window.sysUpdateProgress && window.sysUpdateProgress(0)");
                            java.io.File f = UpdateChecker.download(MainActivity.this, m, new UpdateChecker.Progress() {
                                public void onProgress(int pct) {
                                    toPage("window.sysUpdateProgress && window.sysUpdateProgress(" + pct + ")");
                                }
                            });
                            if (f == null) out.put("state", "failed");
                            else { out.put("state", "ready"); out.put("size", f.length()); }
                        }
                    } catch (Exception e) {
                        try { out.put("state", "failed"); } catch (Exception ignored) { }
                    }
                    toPage("window.sysUpdate && window.sysUpdate(" + jsStr(out.toString()) + ")");
                }
            }).start();
        }

        /** re-check the hash of what is on disk before every install, then open the installer */
        @JavascriptInterface
        public void updateInstall() {
            new Thread(new Runnable() {
                public void run() {
                    org.json.JSONObject out = new org.json.JSONObject();
                    try {
                        org.json.JSONObject m = UpdateChecker.cached(MainActivity.this);
                        int code = m == null ? 0 : m.optInt("versionCode", 0);
                        String sha = m == null ? "" : m.optString("sha256", "");
                        java.io.File f = UpdateChecker.verified(MainActivity.this, code, sha);
                        if (f == null) out.put("state", "failed");
                        else if (!UpdateChecker.canInstall(MainActivity.this)) out.put("state", "permission");
                        else out.put("state", UpdateChecker.install(MainActivity.this, f) ? "installing" : "failed");
                    } catch (Exception e) {
                        try { out.put("state", "failed"); } catch (Exception ignored) { }
                    }
                    toPage("window.sysUpdate && window.sysUpdate(" + jsStr(out.toString()) + ")");
                }
            }).start();
        }

        /** the one-time allow-installs-from-this-app screen */
        @JavascriptInterface
        public void updateInstallSettings() {
            runOnUiThread(new Runnable() {
                public void run() { UpdateChecker.openInstallSettings(MainActivity.this); }
            });
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != REQ_TONE) return;
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        android.net.Uri u = data.getData();
        String name = "";
        String id = "";
        try {
            name = TonePlayer.displayName(this, u);
            id = ToneLibrary.add(this, u, name);
        } catch (Exception e) { /* nothing was copied, so nothing gets added */ }
        final String js = "window.toneAdded && window.toneAdded(" + jsStr(id) + "," + jsStr(name) + ")";
        if (web != null) web.post(new Runnable() { public void run() { try { web.evaluateJavascript(js, null); } catch (Exception e) { } } });
    }

    private void toPage(final String js) {
        if (web != null) web.post(new Runnable() {
            public void run() { try { web.evaluateJavascript(js, null); } catch (Exception e) { } }
        });
    }

    private static String jsStr(String v) {
        String s2 = v == null ? "" : v.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ");
        return "'" + s2 + "'";
    }

    @Override
    protected void onResume() {
        super.onResume();
        // an update or a reboot can drop every alarm the OS was holding: re-arm on every return
        ReminderScheduler.rescheduleAll(this);
        AlarmScheduler.rescheduleSlots(this);
        // at most once a day: is there a newer build? (silent and inert while no host is set)
        if (UpdateChecker.enabled() && UpdateChecker.due(this, false)) {
            new Thread(new Runnable() {
                public void run() {
                    org.json.JSONObject st = UpdateChecker.check(MainActivity.this, false);
                    try {
                        if ("available".equals(st.optString("state"))) {
                            UpdateChecker.notifyAvailable(MainActivity.this, st.optInt("versionCode", 0), st.optString("notesAr", ""));
                        }
                    } catch (Exception e) { }
                    toPage("window.sysUpdate && window.sysUpdate(" + jsStr(st.toString()) + ")");
                }
            }).start();
        }
        // the WebView stops running JS while the app is away, so tell the page to re-read the clock
        if (web != null) {
            web.postDelayed(new Runnable() {
                public void run() {
                    if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('sysresume'))", null);
                }
            }, 120);
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (server != null) server.stop();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}

/** Serves the bundled assets over http://127.0.0.1:<random port>/ so the WebView gets a real http origin. */
class LocalServer {

    public interface AssetSource {
        InputStream open(String name) throws IOException;
    }

    private final AssetSource assets;
    private ServerSocket socket;
    private volatile boolean running = true;

    LocalServer(AssetSource assets) {
        this.assets = assets;
    }

    /** fixed, so the WebView origin (and therefore localStorage) is the same on every launch */
    private static final int[] PORTS = { 47123, 47124, 47125 };

    void start() throws IOException {
        IOException last = null;
        for (int i = 0; i < PORTS.length; i++) {
            try {
                ServerSocket s = new ServerSocket();
                s.setReuseAddress(true);
                s.bind(new java.net.InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORTS[i]), 64);
                socket = s;
                break;
            } catch (IOException e) {
                last = e;
                socket = null;
            }
        }
        if (socket == null) throw (last != null ? last : new IOException("no loopback port"));
        Thread t = new Thread(new Runnable() {
            public void run() { loop(); }
        }, "asset-server");
        t.setDaemon(true);
        t.start();
    }

    int getPort() {
        return socket.getLocalPort();
    }

    void stop() {
        running = false;
        try { socket.close(); } catch (IOException ignored) { }
    }

    private void loop() {
        while (running) {
            try {
                final Socket client = socket.accept();
                Thread t = new Thread(new Runnable() {
                    public void run() { handle(client); }
                }, "asset-conn");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                return;
            }
        }
    }

    private void handle(Socket client) {
        OutputStream out = null;
        try {
            BufferedReader reader = new BufferedReader(new InputStreamReader(client.getInputStream(), "UTF-8"));
            String requestLine = reader.readLine();
            if (requestLine == null) { client.close(); return; }
            String header;
            while ((header = reader.readLine()) != null && header.length() > 0) { }

            String[] parts = requestLine.split(" ");
            String path = parts.length > 1 ? parts[1] : "/";
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            if (path.equals("/") || path.length() == 0) path = "/index.html";
            if (path.startsWith("/")) path = path.substring(1);

            byte[] body;
            int status = 200;
            String type = contentType(path);
            try {
                InputStream in = assets.open(path);
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) > 0) buffer.write(chunk, 0, n);
                in.close();
                body = buffer.toByteArray();
            } catch (IOException missing) {
                status = 404;
                type = "text/plain; charset=utf-8";
                body = "not found".getBytes("UTF-8");
            }

            String head = "HTTP/1.1 " + (status == 200 ? "200 OK" : "404 Not Found") + "\r\n"
                    + "Content-Type: " + type + "\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Connection: close\r\n\r\n";
            out = client.getOutputStream();
            out.write(head.getBytes("UTF-8"));
            out.write(body);
            out.flush();
            client.close();
        } catch (Exception e) {
            try { client.close(); } catch (IOException ignored) { }
        }
    }

    private String contentType(String name) {
        if (name.endsWith(".html")) return "text/html; charset=utf-8";
        if (name.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (name.endsWith(".css")) return "text/css; charset=utf-8";
        if (name.endsWith(".json") || name.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".svg")) return "image/svg+xml";
        if (name.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }
}
