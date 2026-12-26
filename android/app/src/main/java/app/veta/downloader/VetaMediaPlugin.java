package app.veta.downloader;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaMuxer;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONArray;
import org.json.JSONObject;
import org.schabi.newpipe.extractor.Image;
import org.schabi.newpipe.extractor.MediaFormat;
import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.StreamingService;
import org.schabi.newpipe.extractor.localization.ContentCountry;
import org.schabi.newpipe.extractor.localization.Localization;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.DeliveryMethod;
import org.schabi.newpipe.extractor.stream.StreamInfo;
import org.schabi.newpipe.extractor.stream.VideoStream;

@CapacitorPlugin(
        name = "VetaMedia",
        permissions = {
                @Permission(
                        strings = {Manifest.permission.WRITE_EXTERNAL_STORAGE},
                        alias = "storage"
                )
        }
)
public class VetaMediaPlugin extends Plugin {
    private static final String USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
    private static final Pattern URL_PATTERN =
            Pattern.compile("https?://[^\\s\"'<>]+", Pattern.CASE_INSENSITIVE);

    private static volatile boolean newPipeInitialized = false;
    private static volatile String pendingSharedText = null;
    private static WeakReference<VetaMediaPlugin> activeInstance = null;

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private OkHttpClient downloadClient;

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        ensureNewPipeInit();
        downloadClient = OkHttpDownloaderImpl.getInstance()
                .getHttpClient()
                .newBuilder()
                .readTimeout(120, TimeUnit.SECONDS)
                .build();
    }

    public static void storeSharedText(String rawText) {
        if (rawText == null || rawText.trim().isEmpty()) {
            return;
        }
        String cleaned = extractFirstUrl(rawText);
        if (cleaned == null) {
            cleaned = rawText.trim();
        }
        pendingSharedText = cleaned;
        VetaMediaPlugin plugin = activeInstance != null ? activeInstance.get() : null;
        if (plugin != null) {
            JSObject payload = new JSObject();
            payload.put("url", cleaned);
            plugin.notifyListeners("nativeShareReceived", payload, true);
        }
    }

    private static synchronized void ensureNewPipeInit() {
        if (!newPipeInitialized) {
            NewPipe.init(
                    OkHttpDownloaderImpl.getInstance(),
                    Localization.DEFAULT,
                    ContentCountry.DEFAULT);
            newPipeInitialized = true;
        }
    }

    @PluginMethod
    public void getPendingShare(PluginCall call) {
        String text = pendingSharedText;
        pendingSharedText = null;
        JSObject result = new JSObject();
        result.put("url", text != null ? text : "");
        call.resolve(result);
    }

    @PluginMethod
    public void extractMedia(PluginCall call) {
        final String rawUrl = call.getString("url", "");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Enlace vacío o inválido.");
            return;
        }

        final String mode = call.getString("mode", "auto");
        final String quality = call.getString("quality", "1080");
        final String codec = call.getString("codec", "h264");
        final String audioFormat = call.getString("audioFormat", "mp3");
        final String filenameStyle = call.getString("filenameStyle", "pretty");

        executor.execute(() -> {
            final String cleanUrl = rawUrl.trim();
            try {
                StreamingService matchedService = null;
                try {
                    ensureNewPipeInit();
                    matchedService = NewPipe.getServiceByUrl(cleanUrl);
                } catch (Exception ignored) {
                    // Not directly handled by NewPipeExtractor; try fallback extractors below
                }

                if (matchedService == null) {
                    JSObject fallbackResult = tryFallbackExtractors(
                            cleanUrl, mode, quality, filenameStyle);
                    if (fallbackResult != null) {
                        call.resolve(fallbackResult);
                        return;
                    }
                    call.reject("Esta plataforma no es compatible de forma directa en la app nativa todavía.");
                    return;
                }

                StreamInfo info = StreamInfo.getInfo(matchedService, cleanUrl);

                String title = safeString(info.getName(), "video");
                String author = safeString(info.getUploaderName(), "");
                String thumbnail = pickBestThumbnail(info.getThumbnails());
                String serviceName = "YouTube";
                try {
                    StreamingService service = info.getService();
                    if (service != null && service.getServiceInfo() != null) {
                        serviceName = safeString(service.getServiceInfo().getName(), "YouTube");
                    }
                } catch (Exception ignored) {
                    // keep default
                }

                List<VideoStream> muxedVideos = filterHttpVideoStreams(info.getVideoStreams());
                List<VideoStream> dashVideos = filterHttpVideoStreams(info.getVideoOnlyStreams());
                List<AudioStream> audioStreams = filterHttpAudioStreams(info.getAudioStreams());

                String videoUrl = null;
                String audioUrl = null;
                boolean needsMux = false;
                boolean stripAudio = false;
                String outputFormat = "mp4";
                String mimeType = "video/mp4";
                String extension = "mp4";
                String appliedLabel = "";
                int selectedHeight = 0;

                if ("audio".equals(mode)) {
                    AudioStream chosenAudio = pickBestAudioStream(audioStreams, false);
                    if (chosenAudio == null) {
                        call.reject("No se encontró ninguna pista de audio descargable para este video.");
                        return;
                    }
                    audioUrl = chosenAudio.getContent();
                    MediaFormat fmt = chosenAudio.getFormat();
                    if (fmt == MediaFormat.WEBMA || fmt == MediaFormat.WEBMA_OPUS) {
                        extension = "webm";
                        mimeType = "audio/webm";
                        outputFormat = "webm";
                    } else if (fmt == MediaFormat.OPUS) {
                        extension = "opus";
                        mimeType = "audio/opus";
                        outputFormat = "opus";
                    } else {
                        extension = fmt != null ? fmt.suffix : "m4a";
                        mimeType = fmt != null ? fmt.mimeType : "audio/mp4";
                        outputFormat = extension;
                    }
                    int bitrate = Math.max(0, chosenAudio.getAverageBitrate());
                    appliedLabel = extension.toUpperCase(Locale.ROOT)
                            + (bitrate > 0 ? " · " + bitrate + " kbps" : "");
                    if (!"best".equals(audioFormat) && !"m4a".equals(audioFormat)) {
                        appliedLabel += " (original nativo)";
                    }
                } else if ("mute".equals(mode)) {
                    int targetHeight = parseTargetHeight(quality);
                    VideoStream chosenDash = pickBestVideoStream(dashVideos, targetHeight, codec, true);
                    VideoStream chosenMuxed = pickBestVideoStream(muxedVideos, targetHeight, codec, true);
                    VideoStream chosen = chosenDash != null ? chosenDash : chosenMuxed;
                    if (chosen == null) {
                        call.reject("No se encontró un flujo de video compatible para este enlace.");
                        return;
                    }
                    videoUrl = chosen.getContent();
                    selectedHeight = chosen.getHeight();
                    MediaFormat fmt = chosen.getFormat();
                    boolean isWebm = fmt == MediaFormat.WEBM;
                    outputFormat = isWebm ? "webm" : "mp4";
                    extension = outputFormat;
                    mimeType = isWebm ? "video/webm" : "video/mp4";
                    stripAudio = true;
                    needsMux = true;
                    appliedLabel = (selectedHeight > 0 ? selectedHeight + "p" : safeString(chosen.getResolution(), "Video"))
                            + " · Sin audio · " + outputFormat.toUpperCase(Locale.ROOT);
                } else {
                    // Auto mode (video + audio)
                    int targetHeight = parseTargetHeight(quality);

                    VideoStream chosenMuxed = pickBestVideoStream(muxedVideos, targetHeight, "h264", true);
                    VideoStream chosenDashMp4 = pickBestVideoStream(dashVideos, targetHeight, "h264", true);
                    AudioStream chosenM4a = pickBestAudioStream(audioStreams, true);

                    boolean muxedSatisfies = chosenMuxed != null
                            && chosenMuxed.getHeight() > 0
                            && (targetHeight <= 360 || chosenMuxed.getHeight() >= Math.min(targetHeight, 720))
                            && (chosenDashMp4 == null || chosenDashMp4.getHeight() <= chosenMuxed.getHeight());

                    if (muxedSatisfies) {
                        videoUrl = chosenMuxed.getContent();
                        selectedHeight = chosenMuxed.getHeight();
                        extension = "mp4";
                        outputFormat = "mp4";
                        mimeType = "video/mp4";
                        needsMux = false;
                        appliedLabel = selectedHeight + "p · MP4 directo";
                    } else if (chosenDashMp4 != null && chosenM4a != null) {
                        videoUrl = chosenDashMp4.getContent();
                        audioUrl = chosenM4a.getContent();
                        selectedHeight = chosenDashMp4.getHeight();
                        extension = "mp4";
                        outputFormat = "mp4";
                        mimeType = "video/mp4";
                        needsMux = true;
                        appliedLabel = (selectedHeight > 0 ? selectedHeight + "p" : "HD") + " · MP4 (H.264 + AAC)";
                    } else {
                        // Fallback to WebM DASH (VP9 + Opus) muxed natively into WebM if MP4/M4A unavailable
                        VideoStream chosenAnyDash = pickBestVideoStream(dashVideos, targetHeight, codec, false);
                        AudioStream chosenAnyAudio = pickBestAudioStream(audioStreams, false);
                        if (chosenAnyDash != null && chosenAnyAudio != null
                                && chosenAnyDash.getFormat() == MediaFormat.WEBM
                                && (chosenAnyAudio.getFormat() == MediaFormat.WEBMA
                                || chosenAnyAudio.getFormat() == MediaFormat.WEBMA_OPUS
                                || chosenAnyAudio.getFormat() == MediaFormat.OPUS)) {
                            videoUrl = chosenAnyDash.getContent();
                            audioUrl = chosenAnyAudio.getContent();
                            selectedHeight = chosenAnyDash.getHeight();
                            extension = "webm";
                            outputFormat = "webm";
                            mimeType = "video/webm";
                            needsMux = true;
                            appliedLabel = (selectedHeight > 0 ? selectedHeight + "p" : "HD") + " · WebM (VP9)";
                        } else if (chosenMuxed != null) {
                            videoUrl = chosenMuxed.getContent();
                            selectedHeight = chosenMuxed.getHeight();
                            MediaFormat fmt = chosenMuxed.getFormat();
                            extension = fmt != null ? fmt.suffix : "mp4";
                            outputFormat = extension;
                            mimeType = fmt != null ? fmt.mimeType : "video/mp4";
                            needsMux = false;
                            appliedLabel = (selectedHeight > 0 ? selectedHeight + "p" : "Video") + " · Directo";
                        } else {
                            call.reject("No se encontraron flujos compatibles de video y audio.");
                            return;
                        }
                    }
                }

                String filename = buildSafeFilename(title, author, info.getId(), extension, filenameStyle);

                JSArray qualitiesArr = new JSArray();
                for (VideoStream vs : dashVideos) {
                    if (vs.getHeight() > 0) {
                        JSObject qObj = new JSObject();
                        qObj.put("height", vs.getHeight());
                        qObj.put("resolution", safeString(vs.getResolution(), vs.getHeight() + "p"));
                        qObj.put("codec", safeString(vs.getCodec(), ""));
                        qualitiesArr.put(qObj);
                    }
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("title", title);
                res.put("author", author);
                res.put("thumbnail", thumbnail != null ? thumbnail : "");
                res.put("platformLabel", serviceName);
                res.put("filename", filename);
                res.put("mimeType", mimeType);
                res.put("outputFormat", outputFormat);
                res.put("appliedLabel", appliedLabel);
                res.put("selectedHeight", selectedHeight);
                res.put("needsMux", needsMux);
                res.put("stripAudio", stripAudio);
                res.put("videoUrl", videoUrl != null ? videoUrl : "");
                res.put("audioUrl", audioUrl != null ? audioUrl : "");
                res.put("availableQualities", qualitiesArr);
                call.resolve(res);
            } catch (Exception err) {
                String msg = err.getMessage();
                if (msg == null || msg.trim().isEmpty()) {
                    msg = "No se pudo extraer este video desde el dispositivo.";
                }
                call.reject(msg, err);
            }
        });
    }

    @PluginMethod
    public void downloadAndSave(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionCallback");
            return;
        }
        executeDownloadAndSave(call);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            executeDownloadAndSave(call);
        } else {
            call.reject("Se necesita permiso de almacenamiento para guardar archivos en Descargas.");
        }
    }

    private void executeDownloadAndSave(PluginCall call) {
        final String videoUrl = call.getString("videoUrl", "");
        final String audioUrl = call.getString("audioUrl", "");
        final String filename = sanitizeFileName(call.getString("filename", "veta_video.mp4"));
        final String mimeType = call.getString("mimeType", "video/mp4");
        final String outputFormat = call.getString("outputFormat", "mp4");
        final boolean needsMux = Boolean.TRUE.equals(call.getBoolean("needsMux", false));
        final boolean stripAudio = Boolean.TRUE.equals(call.getBoolean("stripAudio", false));

        if ((videoUrl == null || videoUrl.isEmpty()) && (audioUrl == null || audioUrl.isEmpty())) {
            call.reject("No hay URL de descarga válida.");
            return;
        }

        executor.execute(() -> {
            File cacheDir = getContext().getCacheDir();
            String stamp = String.valueOf(System.currentTimeMillis());
            File tempVideo = new File(cacheDir, "veta_v_" + stamp + ".tmp");
            File tempAudio = new File(cacheDir, "veta_a_" + stamp + ".tmp");
            File tempMuxed = new File(cacheDir, "veta_m_" + stamp + "." + outputFormat);
            File finalSourceFile = null;

            try {
                boolean hasVideo = videoUrl != null && !videoUrl.isEmpty();
                boolean hasAudio = audioUrl != null && !audioUrl.isEmpty();

                if (hasVideo && hasAudio && needsMux) {
                    emitProgress("downloading_video", 2, 0, 0, "Descargando pista de video…");
                    downloadToFile(videoUrl, tempVideo, 2, 58, "Descargando pista de video…");

                    emitProgress("downloading_audio", 60, 0, 0, "Descargando pista de audio…");
                    downloadToFile(audioUrl, tempAudio, 60, 78, "Descargando pista de audio…");

                    emitProgress("muxing", 80, 0, 0, "Uniendo video y audio en el teléfono…");
                    muxStreams(tempVideo, tempAudio, tempMuxed, outputFormat, false);
                    finalSourceFile = tempMuxed;
                } else if (hasVideo && (needsMux || stripAudio)) {
                    emitProgress("downloading_video", 5, 0, 0, "Descargando video…");
                    downloadToFile(videoUrl, tempVideo, 5, 78, "Descargando video…");

                    emitProgress("muxing", 80, 0, 0,
                            stripAudio ? "Eliminando pista de audio…" : "Empaquetando video…");
                    muxStreams(tempVideo, null, tempMuxed, outputFormat, true);
                    finalSourceFile = tempMuxed;
                } else if (hasVideo) {
                    emitProgress("downloading_video", 5, 0, 0, "Descargando video…");
                    downloadToFile(videoUrl, tempVideo, 5, 92, "Descargando video…");
                    finalSourceFile = tempVideo;
                } else {
                    emitProgress("downloading_audio", 5, 0, 0, "Descargando audio…");
                    downloadToFile(audioUrl, tempAudio, 5, 92, "Descargando audio…");
                    finalSourceFile = tempAudio;
                }

                emitProgress("saving", 95, finalSourceFile.length(), finalSourceFile.length(),
                        "Guardando en Descargas/Veta…");

                SavedFileInfo saved = saveToPublicDownloads(
                        getContext(), finalSourceFile, filename, mimeType);

                emitProgress("done", 100, saved.bytes, saved.bytes, "¡Archivo guardado!");

                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("filename", saved.filename);
                result.put("displayPath", saved.displayPath);
                result.put("bytes", saved.bytes);
                result.put("contentUri", saved.contentUri);
                result.put("mimeType", mimeType);
                call.resolve(result);
            } catch (Exception err) {
                String msg = err.getMessage();
                if (msg == null || msg.trim().isEmpty()) {
                    msg = "No se pudo completar la descarga en el teléfono.";
                }
                emitProgress("error", 0, 0, 0, msg);
                call.reject(msg, err);
            } finally {
                deleteQuietly(tempVideo);
                deleteQuietly(tempAudio);
                deleteQuietly(tempMuxed);
            }
        });
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String uriStr = call.getString("contentUri", "");
        String mimeType = call.getString("mimeType", "*/*");
        String title = call.getString("title", "Compartir archivo");

        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("No hay referencia del archivo para compartir.");
            return;
        }

        try {
            Uri uri = Uri.parse(uriStr);
            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(mimeType);
            shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception err) {
            call.reject("No se pudo abrir el menú Compartir de Android.", err);
        }
    }

    private void emitProgress(
            String phase, int percent, long loadedBytes, long totalBytes, String label) {
        JSObject data = new JSObject();
        data.put("phase", phase);
        data.put("percent", Math.max(0, Math.min(100, percent)));
        data.put("loadedBytes", loadedBytes);
        data.put("totalBytes", totalBytes);
        data.put("label", label);
        notifyListeners("nativeProgress", data, false);
    }

    private void downloadToFile(
            String url, File dest, int startPct, int endPct, String label) throws IOException {
        Request request = new Request.Builder()
                .url(url)
                .header("User-Agent", USER_AGENT)
                .build();

        try (Response response = downloadClient.newCall(request).execute()) {
            if (!response.isSuccessful()) {
                throw new IOException("El servidor devolvió HTTP " + response.code());
            }
            ResponseBody body = response.body();
            if (body == null) {
                throw new IOException("Respuesta vacía al descargar flujo.");
            }

            long total = body.contentLength();
            long downloaded = 0L;
            int lastPct = startPct;
            long lastEmitAt = 0L;

            try (InputStream in = new BufferedInputStream(body.byteStream(), 32 * 1024);
                 OutputStream out = new FileOutputStream(dest)) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    downloaded += read;

                    long now = System.currentTimeMillis();
                    int pct = startPct;
                    if (total > 0) {
                        pct = startPct + (int) Math.round(((double) downloaded / total) * (endPct - startPct));
                    }
                    if (pct != lastPct && now - lastEmitAt >= 150) {
                        lastPct = pct;
                        lastEmitAt = now;
                        emitProgress("downloading", pct, downloaded, total, label);
                    }
                }
                out.flush();
            }

            if (dest.length() == 0) {
                throw new IOException("El archivo descargado resultó vacío.");
            }
            emitProgress("downloading", endPct, dest.length(), Math.max(total, dest.length()), label);
        }
    }

    private void muxStreams(
            File videoFile, File audioFile, File outputFile, String outputFormat, boolean videoOnly)
            throws IOException {
        int muxerFormat = "webm".equalsIgnoreCase(outputFormat)
                ? MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM
                : MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4;

        MediaExtractor videoExtractor = new MediaExtractor();
        MediaExtractor audioExtractor = (!videoOnly && audioFile != null) ? new MediaExtractor() : null;
        MediaMuxer muxer = null;

        try {
            videoExtractor.setDataSource(videoFile.getAbsolutePath());
            int videoSourceTrack = findFirstTrack(videoExtractor, "video/");
            if (videoSourceTrack < 0) {
                throw new IOException("No se detectó pista de video en el flujo descargado.");
            }
            videoExtractor.selectTrack(videoSourceTrack);
            android.media.MediaFormat videoFormat = videoExtractor.getTrackFormat(videoSourceTrack);

            int audioSourceTrack = -1;
            android.media.MediaFormat audioFormat = null;
            if (audioExtractor != null) {
                audioExtractor.setDataSource(audioFile.getAbsolutePath());
                audioSourceTrack = findFirstTrack(audioExtractor, "audio/");
                if (audioSourceTrack >= 0) {
                    audioExtractor.selectTrack(audioSourceTrack);
                    audioFormat = audioExtractor.getTrackFormat(audioSourceTrack);
                }
            }

            muxer = new MediaMuxer(outputFile.getAbsolutePath(), muxerFormat);
            int videoDestTrack = muxer.addTrack(videoFormat);
            int audioDestTrack = audioFormat != null ? muxer.addTrack(audioFormat) : -1;
            muxer.start();

            long videoDurationUs = videoFormat.containsKey(android.media.MediaFormat.KEY_DURATION)
                    ? videoFormat.getLong(android.media.MediaFormat.KEY_DURATION)
                    : 0L;

            ByteBuffer buffer = ByteBuffer.allocate(1024 * 1024);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            long lastEmit = 0L;

            while (true) {
                info.offset = 0;
                info.size = videoExtractor.readSampleData(buffer, 0);
                if (info.size < 0) {
                    break;
                }
                info.presentationTimeUs = videoExtractor.getSampleTime();
                info.flags = mapSampleFlags(videoExtractor.getSampleFlags());
                muxer.writeSampleData(videoDestTrack, buffer, info);
                videoExtractor.advance();

                if (videoDurationUs > 0) {
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= 200) {
                        lastEmit = now;
                        int pct = 80 + (int) Math.min(10,
                                Math.round(((double) info.presentationTimeUs / videoDurationUs) * 10.0));
                        emitProgress("muxing", pct, 0, 0,
                                videoOnly ? "Limpiando pista de audio…" : "Uniendo video y audio…");
                    }
                }
            }

            if (audioExtractor != null && audioDestTrack >= 0) {
                while (true) {
                    info.offset = 0;
                    info.size = audioExtractor.readSampleData(buffer, 0);
                    if (info.size < 0) {
                        break;
                    }
                    info.presentationTimeUs = audioExtractor.getSampleTime();
                    info.flags = mapSampleFlags(audioExtractor.getSampleFlags());
                    muxer.writeSampleData(audioDestTrack, buffer, info);
                    audioExtractor.advance();
                }
            }

            muxer.stop();
        } finally {
            try {
                videoExtractor.release();
            } catch (Exception ignored) {
                // ignore
            }
            if (audioExtractor != null) {
                try {
                    audioExtractor.release();
                } catch (Exception ignored) {
                    // ignore
                }
            }
            if (muxer != null) {
                try {
                    muxer.release();
                } catch (Exception ignored) {
                    // ignore
                }
            }
        }
    }

    private static int findFirstTrack(MediaExtractor extractor, String mimePrefix) {
        int count = extractor.getTrackCount();
        for (int i = 0; i < count; i++) {
            android.media.MediaFormat format = extractor.getTrackFormat(i);
            String mime = format.getString(android.media.MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith(mimePrefix)) {
                return i;
            }
        }
        return -1;
    }

    private static int mapSampleFlags(int extractorFlags) {
        int flags = 0;
        if ((extractorFlags & MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
            flags |= MediaCodec.BUFFER_FLAG_KEY_FRAME;
        }
        if ((extractorFlags & MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME) != 0) {
            flags |= MediaCodec.BUFFER_FLAG_PARTIAL_FRAME;
        }
        return flags;
    }

    private static final class SavedFileInfo {
        final String filename;
        final String displayPath;
        final String contentUri;
        final long bytes;

        SavedFileInfo(String filename, String displayPath, String contentUri, long bytes) {
            this.filename = filename;
            this.displayPath = displayPath;
            this.contentUri = contentUri;
            this.bytes = bytes;
        }
    }

    private SavedFileInfo saveToPublicDownloads(
            Context context, File source, String desiredFilename, String mimeType)
            throws IOException {
        long fileSize = source.length();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, desiredFilename);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Veta");
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (itemUri == null) {
                throw new IOException("No se pudo crear el archivo en Descargas/Veta.");
            }

            try (InputStream in = new FileInputStream(source);
                 OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) {
                    throw new IOException("No se pudo escribir en Descargas/Veta.");
                }
                copyStream(in, out);
            } catch (IOException err) {
                resolver.delete(itemUri, null, null);
                throw err;
            }

            ContentValues doneValues = new ContentValues();
            doneValues.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(itemUri, doneValues, null, null);

            return new SavedFileInfo(
                    desiredFilename,
                    "Descargas/Veta/" + desiredFilename,
                    itemUri.toString(),
                    fileSize);
        }

        File downloadsDir = Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOWNLOADS);
        File vetaDir = new File(downloadsDir, "Veta");
        if (!vetaDir.exists() && !vetaDir.mkdirs()) {
            throw new IOException("No se pudo crear la carpeta Descargas/Veta.");
        }

        File outFile = ensureUniqueFile(vetaDir, desiredFilename);
        try (InputStream in = new FileInputStream(source);
             OutputStream out = new FileOutputStream(outFile)) {
            copyStream(in, out);
        }

        MediaScannerConnection.scanFile(
                context,
                new String[]{outFile.getAbsolutePath()},
                new String[]{mimeType},
                null);

        Uri providerUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                outFile);

        return new SavedFileInfo(
                outFile.getName(),
                "Descargas/Veta/" + outFile.getName(),
                providerUri.toString(),
                fileSize);
    }

    private static File ensureUniqueFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) {
            return candidate;
        }
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        int index = 1;
        while (candidate.exists()) {
            candidate = new File(dir, base + " (" + index + ")" + ext);
            index++;
        }
        return candidate;
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[32 * 1024];
        int len;
        while ((len = in.read(buffer)) != -1) {
            out.write(buffer, 0, len);
        }
        out.flush();
    }

    private JSObject tryFallbackExtractors(
            String rawUrl, String mode, String quality, String filenameStyle) throws Exception {
        Uri uri = Uri.parse(rawUrl);
        String host = uri.getHost() != null
                ? uri.getHost().toLowerCase(Locale.ROOT).replaceFirst("^(www\\.|m\\.|mobile\\.)", "")
                : "";
        String path = uri.getPath() != null ? uri.getPath() : "";

        // 1. Direct media files (.mp4, .mp3, .m4a, .webm, .jpg, .png, .webp)
        Matcher directMatcher = Pattern.compile(
                "\\.(mp4|m4v|webm|mov|mp3|m4a|ogg|opus|wav|jpg|jpeg|png|webp|gif)$",
                Pattern.CASE_INSENSITIVE).matcher(path);
        if (directMatcher.find()) {
            String ext = directMatcher.group(1).toLowerCase(Locale.ROOT);
            boolean isAudio = ext.equals("mp3") || ext.equals("m4a") || ext.equals("ogg") || ext.equals("opus") || ext.equals("wav");
            boolean isPhoto = ext.equals("jpg") || ext.equals("jpeg") || ext.equals("png") || ext.equals("webp") || ext.equals("gif");
            String mime = isAudio ? "audio/" + (ext.equals("mp3") ? "mpeg" : ext.equals("m4a") ? "mp4" : ext)
                    : isPhoto ? "image/" + (ext.equals("jpg") ? "jpeg" : ext)
                    : "video/" + (ext.equals("mov") ? "quicktime" : ext);
            return buildSimpleResult(
                    "Archivo directo",
                    host,
                    isPhoto ? rawUrl : "",
                    "Enlace directo",
                    buildSafeFilename("archivo_veta", host, "", ext, filenameStyle),
                    mime,
                    ext,
                    ext.toUpperCase(Locale.ROOT),
                    isAudio ? null : rawUrl,
                    isAudio ? rawUrl : null,
                    "mute".equals(mode) && !isAudio && !isPhoto);
        }

        // 2. TikTok (TikWM public API over device IP)
        if (host.equals("tiktok.com") || host.equals("vm.tiktok.com") || host.equals("vt.tiktok.com")) {
            String apiUrl = "https://www.tikwm.com/api/?url="
                    + URLEncoder.encode(rawUrl, "UTF-8") + "&hd=1";
            String body = fetchJsonString(apiUrl);
            if (body != null) {
                JSONObject root = new JSONObject(body);
                if (root.optInt("code", -1) == 0 && root.has("data")) {
                    JSONObject d = root.getJSONObject("data");
                    String title = safeString(d.optString("title"), "tiktok_video");
                    JSONObject authorObj = d.optJSONObject("author");
                    String author = authorObj != null
                            ? safeString(authorObj.optString("nickname"), safeString(authorObj.optString("unique_id"), "TikTok"))
                            : "TikTok";
                    String thumb = d.optString("cover", "");
                    String audioUrl = d.optString("music", "");
                    if ("audio".equals(mode) && !audioUrl.isEmpty()) {
                        return buildSimpleResult(
                                title, author, thumb, "TikTok",
                                buildSafeFilename(title, author, d.optString("id"), "mp3", filenameStyle),
                                "audio/mpeg", "mp3", "MP3 · Audio TikTok",
                                null, audioUrl, false);
                    }
                    boolean preferHd = "max".equals(quality) || "2160".equals(quality) || "1440".equals(quality) || "1080".equals(quality) || "720".equals(quality);
                    String vidUrl = preferHd
                            ? firstNonEmpty(d.optString("hdplay"), d.optString("play"), d.optString("wmplay"))
                            : firstNonEmpty(d.optString("play"), d.optString("hdplay"), d.optString("wmplay"));
                    if (!vidUrl.isEmpty()) {
                        return buildSimpleResult(
                                title, author, thumb, "TikTok",
                                buildSafeFilename(title, author, d.optString("id"), "mp4", filenameStyle),
                                "video/mp4", "mp4",
                                "mute".equals(mode) ? "MP4 · Sin audio" : "MP4 · Sin marca de agua",
                                vidUrl, null, "mute".equals(mode));
                    }
                }
            }
        }

        // 3. X / Twitter (FxTwitter API over device IP)
        if (host.equals("x.com") || host.equals("twitter.com") || host.equals("fxtwitter.com") || host.equals("vxtwitter.com")) {
            Matcher m = Pattern.compile("/([^/]+)/status/(\\d+)").matcher(path);
            if (m.find()) {
                String apiUrl = "https://api.fxtwitter.com/" + m.group(1) + "/status/" + m.group(2);
                String body = fetchJsonString(apiUrl);
                if (body != null) {
                    JSONObject root = new JSONObject(body);
                    JSONObject tweet = root.optJSONObject("tweet");
                    if (root.optInt("code") == 200 && tweet != null) {
                        JSONObject authorObj = tweet.optJSONObject("author");
                        String author = authorObj != null ? safeString(authorObj.optString("name"), "X") : "X";
                        String title = safeString(tweet.optString("text"), "x_" + m.group(2));
                        if (title.length() > 72) title = title.substring(0, 72);
                        JSONObject media = tweet.optJSONObject("media");
                        JSONArray videos = media != null ? media.optJSONArray("videos") : null;
                        if (videos != null && videos.length() > 0) {
                            JSONObject v = videos.getJSONObject(0);
                            String vidUrl = v.optString("url", "");
                            JSONArray variants = v.optJSONArray("variants");
                            if (variants != null && variants.length() > 0) {
                                int bestBitrate = -1;
                                for (int i = 0; i < variants.length(); i++) {
                                    JSONObject vr = variants.getJSONObject(i);
                                    if ("video/mp4".equals(vr.optString("content_type")) && !vr.optString("url").isEmpty()) {
                                        int br = vr.optInt("bitrate", 0);
                                        if (br > bestBitrate) {
                                            bestBitrate = br;
                                            vidUrl = vr.optString("url");
                                        }
                                    }
                                }
                            }
                            if (!vidUrl.isEmpty()) {
                                return buildSimpleResult(
                                        title, author, v.optString("thumbnail_url", ""), "X / Twitter",
                                        buildSafeFilename(title, author, m.group(2), "mp4", filenameStyle),
                                        "video/mp4", "mp4",
                                        "mute".equals(mode) ? "MP4 · Sin audio" : "MP4 · Alta calidad",
                                        vidUrl, null, "mute".equals(mode));
                            }
                        }
                    }
                }
            }
        }

        // 4. Vimeo progressive config
        if (host.equals("vimeo.com") || host.equals("player.vimeo.com")) {
            Matcher m = Pattern.compile("(\\d{6,})").matcher(path);
            if (m.find()) {
                String body = fetchJsonString("https://player.vimeo.com/video/" + m.group(1) + "/config");
                if (body != null) {
                    JSONObject cfg = new JSONObject(body);
                    JSONObject videoObj = cfg.optJSONObject("video");
                    String title = videoObj != null ? safeString(videoObj.optString("title"), "vimeo_" + m.group(1)) : "vimeo_" + m.group(1);
                    JSONObject owner = videoObj != null ? videoObj.optJSONObject("owner") : null;
                    String author = owner != null ? safeString(owner.optString("name"), "Vimeo") : "Vimeo";
                    JSONObject req = cfg.optJSONObject("request");
                    JSONObject files = req != null ? req.optJSONObject("files") : null;
                    JSONArray prog = files != null ? files.optJSONArray("progressive") : null;
                    if (prog != null && prog.length() > 0) {
                        int targetH = parseTargetHeight(quality);
                        String bestUrl = "";
                        int bestH = -1;
                        for (int i = 0; i < prog.length(); i++) {
                            JSONObject item = prog.getJSONObject(i);
                            String u = item.optString("url", "");
                            int h = item.optInt("height", 0);
                            if (!u.isEmpty() && h <= targetH && h > bestH) {
                                bestH = h;
                                bestUrl = u;
                            }
                        }
                        if (bestUrl.isEmpty()) {
                            bestUrl = prog.getJSONObject(0).optString("url", "");
                            bestH = prog.getJSONObject(0).optInt("height", 0);
                        }
                        if (!bestUrl.isEmpty()) {
                            return buildSimpleResult(
                                    title, author, "", "Vimeo",
                                    buildSafeFilename(title, author, m.group(1), "mp4", filenameStyle),
                                    "video/mp4", "mp4",
                                    (bestH > 0 ? bestH + "p" : "MP4") + ("mute".equals(mode) ? " · Sin audio" : ""),
                                    bestUrl, null, "mute".equals(mode));
                        }
                    }
                }
            }
        }

        return null;
    }

    private String fetchJsonString(String url) {
        Request req = new Request.Builder()
                .url(url)
                .header("Accept", "application/json")
                .header("User-Agent", USER_AGENT)
                .build();
        try (Response res = OkHttpDownloaderImpl.getInstance().getHttpClient().newCall(req).execute()) {
            if (!res.isSuccessful()) return null;
            ResponseBody body = res.body();
            return body != null ? body.string() : null;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static JSObject buildSimpleResult(
            String title,
            String author,
            String thumbnail,
            String platformLabel,
            String filename,
            String mimeType,
            String outputFormat,
            String appliedLabel,
            String videoUrl,
            String audioUrl,
            boolean stripAudio) {
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("title", title);
        res.put("author", author);
        res.put("thumbnail", thumbnail != null ? thumbnail : "");
        res.put("platformLabel", platformLabel);
        res.put("filename", filename);
        res.put("mimeType", mimeType);
        res.put("outputFormat", outputFormat);
        res.put("appliedLabel", appliedLabel);
        res.put("selectedHeight", 0);
        res.put("needsMux", stripAudio);
        res.put("stripAudio", stripAudio);
        res.put("videoUrl", videoUrl != null ? videoUrl : "");
        res.put("audioUrl", audioUrl != null ? audioUrl : "");
        res.put("availableQualities", new JSArray());
        return res;
    }

    private static String firstNonEmpty(String... values) {
        for (String v : values) {
            if (v != null && !v.trim().isEmpty()) {
                return v.trim();
            }
        }
        return "";
    }

    private static List<VideoStream> filterHttpVideoStreams(List<VideoStream> raw) {
        List<VideoStream> list = new ArrayList<>();
        if (raw == null) {
            return list;
        }
        for (VideoStream s : raw) {
            if (s != null && s.isUrl()
                    && s.getDeliveryMethod() == DeliveryMethod.PROGRESSIVE_HTTP
                    && s.getContent() != null && !s.getContent().isEmpty()) {
                list.add(s);
            }
        }
        return list;
    }

    private static List<AudioStream> filterHttpAudioStreams(List<AudioStream> raw) {
        List<AudioStream> list = new ArrayList<>();
        if (raw == null) {
            return list;
        }
        for (AudioStream s : raw) {
            if (s != null && s.isUrl()
                    && s.getDeliveryMethod() == DeliveryMethod.PROGRESSIVE_HTTP
                    && s.getContent() != null && !s.getContent().isEmpty()) {
                list.add(s);
            }
        }
        return list;
    }

    private static VideoStream pickBestVideoStream(
            List<VideoStream> streams, int targetHeight, String preferredCodec, boolean preferMp4) {
        if (streams == null || streams.isEmpty()) {
            return null;
        }
        List<VideoStream> pool = new ArrayList<>();
        if (preferMp4) {
            for (VideoStream s : streams) {
                if (s.getFormat() == MediaFormat.MPEG_4) {
                    pool.add(s);
                }
            }
        }
        if (pool.isEmpty()) {
            if (preferMp4) {
                return null;
            }
            pool.addAll(streams);
        }

        List<VideoStream> withinLimit = new ArrayList<>();
        for (VideoStream s : pool) {
            int h = s.getHeight();
            if (h > 0 && h <= targetHeight) {
                withinLimit.add(s);
            }
        }
        List<VideoStream> candidates = withinLimit.isEmpty() ? pool : withinLimit;

        candidates.sort(Comparator
                .comparingInt((VideoStream s) -> withinLimit.isEmpty() ? -s.getHeight() : s.getHeight())
                .thenComparingInt(s -> codecPreferenceScore(s, preferredCodec))
                .thenComparingInt(VideoStream::getFps)
                .thenComparingInt(VideoStream::getBitrate));

        return candidates.get(candidates.size() - 1);
    }

    private static int codecPreferenceScore(VideoStream stream, String preferredCodec) {
        String codec = stream.getCodec() != null ? stream.getCodec().toLowerCase(Locale.ROOT) : "";
        if ("av1".equals(preferredCodec) && codec.contains("av01")) return 3;
        if ("vp9".equals(preferredCodec) && (codec.contains("vp9") || codec.contains("vp09"))) return 3;
        if ("h264".equals(preferredCodec) && (codec.contains("avc") || codec.contains("h264"))) return 3;
        if (codec.contains("avc") || codec.contains("h264")) return 2;
        return 1;
    }

    private static AudioStream pickBestAudioStream(List<AudioStream> streams, boolean preferM4a) {
        if (streams == null || streams.isEmpty()) {
            return null;
        }
        List<AudioStream> pool = new ArrayList<>();
        if (preferM4a) {
            for (AudioStream s : streams) {
                if (s.getFormat() == MediaFormat.M4A) {
                    pool.add(s);
                }
            }
            if (pool.isEmpty()) {
                return null;
            }
        } else {
            for (AudioStream s : streams) {
                if (s.getFormat() == MediaFormat.M4A) {
                    pool.add(s);
                }
            }
            if (pool.isEmpty()) {
                pool.addAll(streams);
            }
        }

        pool.sort(Comparator
                .comparingInt(AudioStream::getAverageBitrate)
                .thenComparingInt(AudioStream::getBitrate));
        return pool.get(pool.size() - 1);
    }

    private static int parseTargetHeight(String quality) {
        if ("max".equalsIgnoreCase(quality)) {
            return Integer.MAX_VALUE;
        }
        try {
            int parsed = Integer.parseInt(quality);
            return parsed > 0 ? parsed : 1080;
        } catch (NumberFormatException ignored) {
            return 1080;
        }
    }

    private static String pickBestThumbnail(List<Image> thumbnails) {
        if (thumbnails == null || thumbnails.isEmpty()) {
            return null;
        }
        Image best = thumbnails.get(thumbnails.size() - 1);
        for (Image img : thumbnails) {
            if (img != null && img.getWidth() > best.getWidth()) {
                best = img;
            }
        }
        return best != null ? best.getUrl() : null;
    }

    private static String buildSafeFilename(
            String title, String author, String videoId, String ext, String style) {
        String cleanTitle = sanitizeStem(title);
        String cleanAuthor = sanitizeStem(author);
        String base;
        if ("classic".equals(style) || "nerdy".equals(style)) {
            base = cleanTitle + (videoId != null && !videoId.isEmpty() ? "_" + sanitizeStem(videoId) : "");
        } else if ("basic".equals(style)) {
            base = cleanTitle;
        } else {
            base = !cleanAuthor.isEmpty() && !cleanTitle.toLowerCase(Locale.ROOT).contains(cleanAuthor.toLowerCase(Locale.ROOT))
                    ? cleanAuthor + " - " + cleanTitle
                    : cleanTitle;
        }
        if (base.length() > 90) {
            base = base.substring(0, 90).trim();
        }
        if (base.isEmpty()) {
            base = "veta_video";
        }
        return base + "." + ext;
    }

    private static String sanitizeStem(String input) {
        if (input == null) {
            return "";
        }
        return input
                .replaceAll("[\\\\/:*?\"<>|\\r\\n]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static String sanitizeFileName(String input) {
        String cleaned = sanitizeStem(input);
        return cleaned.isEmpty() ? "veta_archivo.mp4" : cleaned;
    }

    private static String extractFirstUrl(String text) {
        if (text == null) {
            return null;
        }
        Matcher matcher = URL_PATTERN.matcher(text);
        return matcher.find() ? matcher.group() : null;
    }

    private static String safeString(String value, String fallback) {
        return value != null && !value.trim().isEmpty() ? value.trim() : fallback;
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }
}
