package com.fares.systemquests;

import android.content.Context;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

/**
 * The alarm sounds he added from his own phone. Each one is copied into the app's own storage when
 * he picks it, so moving or deleting the original afterwards cannot break an alarm. The list is kept
 * in the app's preferences and survives every update; only uninstalling removes it.
 */
class ToneLibrary {

    private static final String KEY = "tones_json";
    private static final String DIR = "tones";

    static File dir(Context c) {
        File d = new File(c.getFilesDir(), DIR);
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static String raw(Context c) {
        return c.getSharedPreferences(AlarmStore.PREFS, Context.MODE_PRIVATE).getString(KEY, "[]");
    }

    private static void save(Context c, String json) {
        c.getSharedPreferences(AlarmStore.PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply();
    }

    /** the list as the page sees it: id, the file's own name, and whether it still plays */
    static String list(Context c) {
        JSONArray out = new JSONArray();
        try {
            JSONArray arr = new JSONArray(raw(c));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String id = o.optString("id", "");
                File f = file(c, id, o.optString("ext", ""));
                JSONObject e = new JSONObject();
                e.put("id", id);
                e.put("name", o.optString("name", ""));
                e.put("missing", !(f != null && f.exists() && f.length() > 0));
                out.put(e);
            }
        } catch (Exception e) { /* an empty list is a fine answer */ }
        return out.toString();
    }

    private static File file(Context c, String id, String ext) {
        if (id == null || id.length() == 0) return null;
        return new File(dir(c), id + (ext == null || ext.length() == 0 ? "" : "." + ext));
    }

    /** the file to play, or "" when this tone cannot be played and the caller must fall back */
    static String pathFor(Context c, String id) {
        if (id == null || id.length() == 0) return "";
        try {
            JSONArray arr = new JSONArray(raw(c));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null || !id.equals(o.optString("id", ""))) continue;
                File f = file(c, id, o.optString("ext", ""));
                if (f != null && f.exists() && f.length() > 0) return f.getAbsolutePath();
            }
        } catch (Exception e) { /* fall through to the system sound */ }
        return "";
    }

    /** copies the picked file into app storage and returns the new tone id */
    static String add(Context c, Uri uri, String displayName) throws Exception {
        String id = "tn" + Long.toString(System.currentTimeMillis(), 36);
        String ext = "bin";
        if (displayName != null) {
            int dot = displayName.lastIndexOf('.');
            if (dot >= 0 && displayName.length() - dot <= 6) ext = displayName.substring(dot + 1).toLowerCase();
        }
        File f = new File(dir(c), id + "." + ext);
        InputStream in = c.getContentResolver().openInputStream(uri);
        if (in == null) throw new Exception("no stream");
        FileOutputStream out = new FileOutputStream(f);
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        out.flush();
        out.close();
        in.close();
        JSONArray arr = new JSONArray(raw(c));
        JSONObject o = new JSONObject();
        o.put("id", id);
        o.put("name", displayName == null || displayName.length() == 0 ? "نغمة" : displayName);
        o.put("ext", ext);
        arr.put(o);
        save(c, arr.toString());
        return id;
    }

    static void remove(Context c, String id) {
        try {
            JSONArray arr = new JSONArray(raw(c));
            JSONArray keep = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                if (id.equals(o.optString("id", ""))) {
                    File f = file(c, id, o.optString("ext", ""));
                    if (f != null && f.exists()) f.delete();
                    continue;
                }
                keep.put(o);
            }
            save(c, keep.toString());
        } catch (Exception e) { /* nothing to remove */ }
    }
}
