package cn.aifly.classnotes;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

public final class MainActivity extends Activity {
    private static final int CREATE_EXPORT_REQUEST = 1401;
    private static final int PICK_PORTRAIT_REQUEST = 1402;
    private WebView webView;
    private ValueCallback<Uri[]> pendingFileChooser;
    private String pendingPayload;
    private String pendingTransactionsCsv;
    private String pendingFilename;
    private boolean pendingJsonOnly;
    private WebViewAssetLoader assetLoader;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        webView = new WebView(this);
        webView.setBackgroundColor(0xFFF5F3ED);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(
                    WebView view, android.webkit.WebResourceRequest request
            ) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                Uri uri = request.getUrl();
                return !("https".equals(uri.getScheme())
                        && "appassets.androidplatform.net".equals(uri.getHost()));
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
            ) {
                if (pendingFileChooser != null) {
                    pendingFileChooser.onReceiveValue(null);
                }
                pendingFileChooser = filePathCallback;
                Intent intent = fileChooserParams.createIntent();
                try {
                    startActivityForResult(intent, PICK_PORTRAIT_REQUEST);
                } catch (Exception exception) {
                    pendingFileChooser = null;
                    filePathCallback.onReceiveValue(null);
                    showToast("无法打开照片选择器");
                }
                return true;
            }
        });
        webView.addJavascriptInterface(new LocalFilesBridge(), "AndroidBridge");
        setContentView(webView);
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_PORTRAIT_REQUEST) {
            if (pendingFileChooser != null) {
                Uri[] result = resultCode == RESULT_OK && data != null && data.getData() != null
                        ? new Uri[]{data.getData()} : null;
                pendingFileChooser.onReceiveValue(result);
                pendingFileChooser = null;
            }
            return;
        }
        if (requestCode != CREATE_EXPORT_REQUEST) {
            return;
        }
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            showToast("已取消保存");
            clearPendingExport();
            return;
        }
        writeExport(data.getData());
    }

    private void writeExport(Uri destination) {
        try (OutputStream output = getContentResolver().openOutputStream(destination)) {
            if (output == null) {
                throw new IllegalStateException("Could not open the selected destination");
            }
            if (pendingJsonOnly) {
                output.write(pendingPayload.getBytes(StandardCharsets.UTF_8));
            } else {
                writeZip(output);
            }
            showToast("学员资料已保存");
        } catch (Exception exception) {
            showToast("保存失败：" + exception.getMessage());
        } finally {
            clearPendingExport();
        }
    }

    private void writeZip(OutputStream output) throws Exception {
        JSONObject root = new JSONObject(pendingPayload);
        JSONObject student = root.getJSONObject("student");
        String photoData = student.optString("photoData", "");
        String photoEntry = "";
        byte[] photoBytes = null;
        if (photoData.startsWith("data:") && photoData.contains(",")) {
            String header = photoData.substring(0, photoData.indexOf(','));
            String extension = header.contains("png") ? ".png"
                    : header.contains("webp") ? ".webp"
                    : header.contains("heic") || header.contains("heif") ? ".heic" : ".jpg";
            photoEntry = "photos/portrait" + extension;
            photoBytes = Base64.decode(photoData.substring(photoData.indexOf(',') + 1), Base64.DEFAULT);
            student.remove("photoData");
            student.put("photoPath", photoEntry);
        } else {
            student.remove("photoData");
            student.put("photoPath", "");
        }

        try (ZipOutputStream zip = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
            addEntry(zip, "student.json", root.toString(2).getBytes(StandardCharsets.UTF_8));
            JSONArray courses = root.optJSONArray("courses");
            addEntry(zip, "courses.csv", coursesCsv(courses).getBytes(StandardCharsets.UTF_8));
            addEntry(zip, "lesson_transactions.csv", pendingTransactionsCsv.getBytes(StandardCharsets.UTF_8));
            if (photoBytes != null) {
                addEntry(zip, photoEntry, photoBytes);
            }
            zip.finish();
        }
    }

    private static String coursesCsv(JSONArray courses) throws Exception {
        StringBuilder csv = new StringBuilder("\uFEFF课程编号,课程名称,开设时间,剩余分钟,剩余小时\r\n");
        if (courses == null) {
            return csv.toString();
        }
        for (int i = 0; i < courses.length(); i++) {
            JSONObject course = courses.getJSONObject(i);
            csv.append(csvCell(course.optString("id"))).append(',')
                    .append(csvCell(course.optString("name"))).append(',')
                    .append(csvCell(course.optString("createdAt"))).append(',')
                    .append(course.optInt("balanceMinutes")).append(',')
                    .append(csvCell(course.optString("balanceHours"))).append("\r\n");
        }
        return csv.toString();
    }

    private static String csvCell(String text) {
        return "\"" + text.replace("\"", "\"\"") + "\"";
    }

    private static void addEntry(ZipOutputStream zip, String name, byte[] content) throws Exception {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(content);
        zip.closeEntry();
    }

    private void clearPendingExport() {
        pendingPayload = null;
        pendingTransactionsCsv = null;
        pendingFilename = null;
        pendingJsonOnly = false;
    }

    private void showToast(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }

    private final class LocalFilesBridge {
        @JavascriptInterface
        public void exportStudentBundle(String filename, String payloadJson, String transactionsCsv) {
            pendingFilename = filename == null || filename.isEmpty() ? "student-records.zip" : filename;
            pendingPayload = payloadJson;
            pendingTransactionsCsv = transactionsCsv;
            pendingJsonOnly = false;
            runOnUiThread(() -> requestCreateDocument("application/zip", pendingFilename));
        }

        @JavascriptInterface
        public void saveTextFile(String filename, String content) {
            pendingFilename = filename == null || filename.isEmpty() ? "student-records.json" : filename;
            pendingPayload = content;
            pendingTransactionsCsv = null;
            pendingJsonOnly = true;
            runOnUiThread(() -> requestCreateDocument("application/json", pendingFilename));
        }
    }

    private void requestCreateDocument(String mimeType, String filename) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        try {
            startActivityForResult(intent, CREATE_EXPORT_REQUEST);
        } catch (Exception exception) {
            clearPendingExport();
            showToast("无法打开文件保存位置");
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
