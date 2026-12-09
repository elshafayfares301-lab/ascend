package com.fares.systemquests;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * Hands one downloaded build to Android's installer.
 *
 * The app has no third-party libraries, so this is the smallest possible file provider: it opens
 * exactly one file, read-only, from the app's own updates folder, and refuses every other path.
 * The installer gets a one-time read grant for that single uri, nothing else.
 */
public class ApkProvider extends ContentProvider {

    static final String AUTHORITY = "com.fares.systemquests.updates";

    static Uri uriFor(Context c, File apk) {
        return Uri.parse("content://" + AUTHORITY + "/" + apk.getName());
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String name = uri == null ? null : uri.getLastPathSegment();
        if (name == null || name.length() == 0 || name.indexOf('/') >= 0 || name.indexOf("..") >= 0) {
            throw new FileNotFoundException("bad name");
        }
        if (!name.endsWith(".apk")) throw new FileNotFoundException("not a build");
        Context c = getContext();
        if (c == null) throw new FileNotFoundException("no context");
        File f = new File(UpdateChecker.updatesDir(c), name);
        if (!f.exists() || !f.isFile()) throw new FileNotFoundException("missing");
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
