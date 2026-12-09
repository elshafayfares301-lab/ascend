package com.fares.systemquests;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * One job: find out whether a newer build exists, fetch it, prove the bytes are the ones the manifest
 * promised, and hand the file to Android's own installer.
 *
 * The manifest is the only thing the app ever reads from the network, and only when he opens the app,
 * at most once a day. If MANIFEST_URL is empty the whole feature stays asleep and the app is offline
 * exactly as before.
 */
public final class UpdateChecker {

    /** where version.json lives. Empty until a host is chosen; nothing runs while it is empty. */
    static final String MANIFEST_URL = "https://raw.githubusercontent.com/elshafayfares301-lab/ascend/main/version.json";

    /**
     * Empty for a public repo, which needs nothing. For a private repo this is a fine-grained token
     * scoped to that one repo, Contents: Read only. It can be revoked on GitHub at any time, and then
     * updates stop until a fresh build reaches him another way.
     */
    static final String GH_TOKEN = "";

    private static final String PREFS = "sysupdates";
    private static final String K_LAST = "last_check";
    private static final String K_MANIFEST = "manifest";
    private static final int NOTIFY_ID = 9911;
    private static final long DAY = 24L * 60L * 60L * 1000L;

    private UpdateChecker() { }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled() {
        return MANIFEST_URL != null && MANIFEST_URL.startsWith("https://");
    }

    static int installedCode(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    static long lastCheck(Context c) {
        return prefs(c).getLong(K_LAST, 0L);
    }

    /** the last manifest we saw, so the screen can still show the notes without a network */
    static JSONObject cached(Context c) {
        String raw = prefs(c).getString(K_MANIFEST, "");
        if (raw == null || raw.length() == 0) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    /** true when a check is allowed now: forced, or the last one is older than a day */
    static boolean due(Context c, boolean force) {
        if (!enabled()) return false;
        if (force) return true;
        long last = lastCheck(c);
        return last <= 0 || System.currentTimeMillis() - last >= DAY;
    }

    /** open a url with the right headers, following redirects by hand so the token only ever goes to github */
    private static HttpURLConnection open(String url, boolean binary) throws Exception {
        String target = url;
        boolean token = GH_TOKEN != null && GH_TOKEN.length() > 0;
        for (int hop = 0; hop < 5; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(target).openConnection();
            c.setConnectTimeout(10000);
            c.setReadTimeout(20000);
            c.setUseCaches(false);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Cache-Control", "no-cache");
            if (binary) c.setRequestProperty("Accept", "application/octet-stream");
            if (token && target.indexOf("github.com") >= 0) {
                c.setRequestProperty("Authorization", "Bearer " + GH_TOKEN);
            }
            int rc = c.getResponseCode();
            if (rc == 301 || rc == 302 || rc == 303 || rc == 307 || rc == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null || loc.length() == 0) throw new Exception("redirect with no target");
                target = loc;
                continue;
            }
            if (rc != 200) { c.disconnect(); throw new Exception("http " + rc); }
            return c;
        }
        throw new Exception("too many redirects");
    }

    /** fetch the manifest. null means no network, host down, or an answer that is not a manifest. */
    static JSONObject fetchManifest() {
        if (!enabled()) return null;
        HttpURLConnection conn = null;
        try {
            conn = open(MANIFEST_URL + (MANIFEST_URL.indexOf('?') >= 0 ? "&" : "?") + "t=" + System.currentTimeMillis(), false);
            InputStream in = conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            byte[] buf = new byte[4096];
            int n;
            int total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > 64 * 1024) { in.close(); return null; } // a manifest is never this big
                sb.append(new String(buf, 0, n, "UTF-8"));
            }
            in.close();
            JSONObject m = new JSONObject(sb.toString());
            if (m.optInt("versionCode", 0) <= 0) return null;
            String apk = m.optString("apk", "");
            if (!apk.startsWith("https://")) return null;
            String sha = m.optString("sha256", "");
            if (sha.length() != 64) return null;
            return m;
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) { } }
        }
    }

    /** the whole check, as the page sees it */
    static JSONObject check(Context c, boolean force) {
        JSONObject out = new JSONObject();
        try {
            int installed = installedCode(c);
            out.put("installed", installed);
            out.put("enabled", enabled());
            if (!enabled()) {
                out.put("state", "disabled");
                return out;
            }
            if (!due(c, force)) {
                JSONObject m = cached(c);
                if (m != null && m.optInt("versionCode", 0) > installed) {
                    out.put("state", "available");
                    out.put("versionCode", m.optInt("versionCode", 0));
                    out.put("notesAr", m.optString("notesAr", ""));
                    out.put("notesEn", m.optString("notesEn", ""));
                    out.put("size", m.optLong("size", 0));
                } else {
                    out.put("state", "current");
                }
                out.put("lastCheck", lastCheck(c));
                return out;
            }
            JSONObject m = fetchManifest();
            prefs(c).edit().putLong(K_LAST, System.currentTimeMillis()).apply();
            if (m == null) {
                out.put("state", "error");
                out.put("lastCheck", lastCheck(c));
                return out;
            }
            prefs(c).edit().putString(K_MANIFEST, m.toString()).apply();
            int code = m.optInt("versionCode", 0);
            out.put("lastCheck", lastCheck(c));
            if (code <= installed) {
                out.put("state", "current");
                return out;
            }
            out.put("state", "available");
            out.put("versionCode", code);
            out.put("notesAr", m.optString("notesAr", ""));
            out.put("notesEn", m.optString("notesEn", ""));
            out.put("size", m.optLong("size", 0));
            return out;
        } catch (Exception e) {
            try { out.put("state", "error"); } catch (Exception ignored) { }
            return out;
        }
    }

    /** where a downloaded build is kept: app-private, wiped with the app */
    static File updatesDir(Context c) {
        File d = new File(c.getFilesDir(), "updates");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static File apkFile(Context c, int code) {
        return new File(updatesDir(c), "ascend-" + code + ".apk");
    }

    interface Progress { void onProgress(int pct); }

    /**
     * Download the build the manifest names, hashing as the bytes arrive.
     * Returns the file only when its SHA-256 and its size both match; anything else is deleted.
     */
    static File download(Context c, JSONObject m, Progress p) {
        HttpURLConnection conn = null;
        File part = null;
        try {
            int code = m.optInt("versionCode", 0);
            String url = m.optString("apk", "");
            String want = m.optString("sha256", "").toLowerCase();
            long wantSize = m.optLong("size", 0);
            File out = apkFile(c, code);
            part = new File(updatesDir(c), out.getName() + ".part");
            if (part.exists()) part.delete();
            if (out.exists()) out.delete();

            conn = open(url, true);
            long len = conn.getContentLength();
            if (wantSize > 0 && len > 0 && len != wantSize) return null;

            MessageDigest md = MessageDigest.getInstance("SHA-256");
            InputStream in = conn.getInputStream();
            FileOutputStream fo = new FileOutputStream(part);
            byte[] buf = new byte[16384];
            long done = 0;
            int n;
            int lastPct = -1;
            try {
                while ((n = in.read(buf)) > 0) {
                    fo.write(buf, 0, n);
                    md.update(buf, 0, n);
                    done += n;
                    if (p != null && wantSize > 0) {
                        int pct = (int) (done * 100 / wantSize);
                        if (pct != lastPct) { lastPct = pct; p.onProgress(pct); }
                    }
                }
            } finally {
                try { fo.getFD().sync(); } catch (Exception ignored) { }
                fo.close();
                in.close();
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : md.digest()) hex.append(String.format("%02x", b));
            String got = hex.toString();
            if (!got.equals(want)) { part.delete(); return null; }
            if (wantSize > 0 && done != wantSize) { part.delete(); return null; }
            if (!part.renameTo(out)) { part.delete(); return null; }
            return out;
        } catch (Exception e) {
            if (part != null) part.delete();
            return null;
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) { } }
        }
    }

    /** a downloaded build that is still on disk and still hashes right */
    static File verified(Context c, int code, String sha) {
        File f = apkFile(c, code);
        if (!f.exists() || f.length() <= 0) return null;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            in.close();
            StringBuilder hex = new StringBuilder();
            for (byte b : md.digest()) hex.append(String.format("%02x", b));
            return hex.toString().equalsIgnoreCase(sha) ? f : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** whether Android will let this app hand over an installer at all */
    static boolean canInstall(Context c) {
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                return c.getPackageManager().canRequestPackageInstalls();
            } catch (Exception e) {
                return false;
            }
        }
        return true;
    }

    /** the one screen he has to allow once */
    static void openInstallSettings(Context c) {
        try {
            Intent i;
            if (Build.VERSION.SDK_INT >= 26) {
                i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()));
            } else {
                i = new Intent(Settings.ACTION_SECURITY_SETTINGS);
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_SECURITY_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i);
            } catch (Exception ignored) { }
        }
    }

    /** hand the verified file to Android's installer; the tap on «تثبيت» is his */
    static boolean install(Context c, File apk) {
        if (apk == null || !apk.exists()) return false;
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(ApkProvider.uriFor(c, apk), "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** one quiet notification when a newer build exists; never for the version he already has */
    static void notifyAvailable(Context c, int code, String notes) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            ReminderReceiver.ensureChannel(c, nm);
            Intent open = new Intent(c, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            open.putExtra("update", code);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent content = PendingIntent.getActivity(c, NOTIFY_ID, open, flags);
            String line = notes == null || notes.length() == 0 ? "نسخة جديدة جاهزة للتثبيت" : notes;
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                b = new Notification.Builder(c, ReminderReceiver.CHANNEL_ID);
            } else {
                b = new Notification.Builder(c);
                b.setPriority(Notification.PRIORITY_HIGH);
            }
            b.setSmallIcon(R.drawable.ic_stat_ascend)
                    .setColor(0xFF7A22E0)
                    .setContentTitle("Ascend · SYQ-" + code)
                    .setContentText(line)
                    .setStyle(new Notification.BigTextStyle().bigText(line))
                    .setAutoCancel(true)
                    .setContentIntent(content)
                    .setWhen(System.currentTimeMillis());
            nm.notify(NOTIFY_ID, b.build());
        } catch (Exception e) { /* a notification is never worth a crash */ }
    }
}
