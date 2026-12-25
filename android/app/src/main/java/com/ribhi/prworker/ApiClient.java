package com.ribhi.prworker;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Talks only to the RIBHI backend (never to PR.SOCIAL directly).
 * The request carries the RIBHI access key header; the PR.SOCIAL token never leaves the server.
 */
final class ApiClient {

    static final class ApiException extends Exception {
        final String code;
        final int status;
        final JSONObject data;

        ApiException(String code, int status, JSONObject data) {
            super(code);
            this.code = code;
            this.status = status;
            this.data = data;
        }
    }

    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 25000;

    private final String baseUrl;
    private final String accessKey;

    ApiClient(String baseUrl, String accessKey) {
        String trimmed = baseUrl == null ? "" : baseUrl.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        this.baseUrl = trimmed;
        this.accessKey = accessKey == null ? "" : accessKey.trim();
    }

    JSONObject request(String method, String path, JSONObject body) throws Exception {
        if (!baseUrl.startsWith("https://")) {
            throw new ApiException("https_required", 0, null);
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(baseUrl + path).openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("X-RIBHI-Key", accessKey);

            if (body != null && !"GET".equals(method)) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(payload);
                }
            }

            int status = conn.getResponseCode();
            InputStream stream = (status >= 200 && status < 400)
                    ? conn.getInputStream()
                    : conn.getErrorStream();
            String text = readAll(stream);

            JSONObject json = null;
            if (text != null && !text.isEmpty()) {
                try {
                    json = new JSONObject(text);
                } catch (Exception ignored) {
                    json = null;
                }
            }
            if (status == 401) {
                throw new ApiException("unauthorized", status, json);
            }
            if (status < 200 || status >= 300) {
                String code = json != null ? json.optString("error", "") : "";
                if (code == null || code.isEmpty() || "null".equals(code)) {
                    code = "http_" + status;
                }
                throw new ApiException(code, status, json);
            }
            return json != null ? json : new JSONObject();
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) {
            return null;
        }
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(in, StandardCharsets.UTF_8))) {
            char[] buffer = new char[4096];
            int read;
            while ((read = reader.read(buffer)) != -1) {
                sb.append(buffer, 0, read);
            }
        }
        return sb.toString();
    }
}
