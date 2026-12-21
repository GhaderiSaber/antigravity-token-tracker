import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {createSseParser, SSE_RELOAD_EVENTS} from './telemetryLogic.js';

export const API_BASE = 'http://localhost:8765';
const SSE_RECONNECT_SECS = 5;
const SSE_READ_CHUNK_BYTES = 4096;

export class ApiClient {
    constructor({onSseStateChange = () => {}, onSseEvent = () => {}} = {}) {
        this._onSseStateChange = onSseStateChange;
        this._onSseEvent = onSseEvent;

        this._httpSession = new Soup.Session({timeout: 12});
        this._sseSession = new Soup.Session({timeout: 0});
        this._encoder = new TextEncoder();
        this._decoder = new TextDecoder('utf-8');
        this._sseDecoder = new TextDecoder('utf-8');

        this._destroyed = false;
        this._sseCancellable = null;
        this._sseStream = null;
        this._sseReconnectTimerId = 0;
        this._sseConnected = false;

        this._sseParser = createSseParser(payload => {
            if (payload.type === 'connected') {
                this._setSseConnected(true);
            } else if (SSE_RELOAD_EVENTS.has(payload.type)) {
                this._onSseEvent(payload);
            }
        });
    }

    _setSseConnected(connected) {
        if (this._sseConnected === connected || this._destroyed)
            return;
        this._sseConnected = connected;
        this._onSseStateChange(connected);
    }

    _requestJson(method, path, bodyObj = null) {
        return new Promise((resolve, reject) => {
            if (this._destroyed) {
                reject(new Error('Client destroyed'));
                return;
            }
            const url = `${API_BASE}${path}`;
            const message = Soup.Message.new(method, url);
            if (!message) {
                reject(new Error(`Invalid URL: ${url}`));
                return;
            }
            if (bodyObj !== null) {
                const payload = this._encoder.encode(JSON.stringify(bodyObj));
                message.set_request_body_from_bytes(
                    'application/json',
                    new GLib.Bytes(payload)
                );
            }
            this._httpSession.send_and_read_async(
                message,
                GLib.PRIORITY_DEFAULT,
                null,
                (session, result) => {
                    try {
                        const bytes = session.send_and_read_finish(result);
                        const status = message.get_status();
                        const text = this._decoder.decode(bytes.get_data() || new Uint8Array());
                        let parsed = {};
                        if (text) {
                            try {
                                parsed = JSON.parse(text);
                            } catch {
                                parsed = {};
                            }
                        }
                        if (status < 200 || status >= 300) {
                            const detail = parsed?.error || parsed?.message || `HTTP ${status}`;
                            reject(new Error(String(detail)));
                            return;
                        }
                        resolve(parsed);
                    } catch (err) {
                        reject(err);
                    }
                }
            );
        });
    }

    fetchQuota(force = false) {
        return this._requestJson('GET', force ? '/api/quota?force=true' : '/api/quota');
    }

    switchAccount(email, surface = 'both') {
        const qs = `?email=${encodeURIComponent(email)}&surface=${encodeURIComponent(surface)}`;
        return this._requestJson('POST', `/api/switch${qs}`);
    }

    syncSurfaces(target) {
        const qs = `?target=${encodeURIComponent(target)}`;
        return this._requestJson('POST', `/api/sync-surfaces${qs}`);
    }

    setShieldEnabled(enabled) {
        return this._requestJson('POST', '/api/shield', {enabled: Boolean(enabled)});
    }

    setBalancerEnabled(enabled) {
        return this._requestJson('POST', '/api/balancer', {enabled: Boolean(enabled)});
    }

    _closeSseStream() {
        if (this._sseCancellable) {
            this._sseCancellable.cancel();
            this._sseCancellable = null;
        }
        if (this._sseStream) {
            const stream = this._sseStream;
            this._sseStream = null;
            try {
                stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
            } catch {
                // ignore close errors during teardown
            }
        }
    }

    _scheduleSseReconnect() {
        if (this._destroyed || this._sseReconnectTimerId)
            return;
        this._setSseConnected(false);
        this._closeSseStream();
        this._sseReconnectTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            SSE_RECONNECT_SECS,
            () => {
                this._sseReconnectTimerId = 0;
                if (!this._destroyed)
                    this.startSse();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _readSseChunk(stream, cancellable) {
        if (this._destroyed || cancellable.is_cancelled())
            return;
        stream.read_bytes_async(
            SSE_READ_CHUNK_BYTES,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (src, result) => {
                if (this._destroyed || cancellable.is_cancelled())
                    return;
                try {
                    const bytes = src.read_bytes_finish(result);
                    if (!bytes || bytes.get_size() === 0) {
                        this._scheduleSseReconnect();
                        return;
                    }
                    const text = this._sseDecoder.decode(bytes.get_data(), {stream: true});
                    if (text)
                        this._sseParser.push(text);
                    this._readSseChunk(src, cancellable);
                } catch {
                    this._scheduleSseReconnect();
                }
            }
        );
    }

    startSse() {
        if (this._destroyed)
            return;
        this._closeSseStream();
        this._sseParser.reset();
        this._sseDecoder = new TextDecoder('utf-8');

        const message = Soup.Message.new('GET', `${API_BASE}/api/events`);
        if (!message) {
            this._scheduleSseReconnect();
            return;
        }
        message.get_request_headers().append('Accept', 'text/event-stream');

        const cancellable = new Gio.Cancellable();
        this._sseCancellable = cancellable;

        this._sseSession.send_async(
            message,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (session, result) => {
                if (this._destroyed || cancellable.is_cancelled())
                    return;
                try {
                    const stream = session.send_finish(result);
                    if (message.get_status() !== Soup.Status.OK) {
                        try {
                            stream.close(null);
                        } catch {
                            // ignore
                        }
                        this._scheduleSseReconnect();
                        return;
                    }
                    this._sseStream = stream;
                    this._setSseConnected(true);
                    this._readSseChunk(stream, cancellable);
                } catch {
                    this._scheduleSseReconnect();
                }
            }
        );
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._sseReconnectTimerId) {
            GLib.source_remove(this._sseReconnectTimerId);
            this._sseReconnectTimerId = 0;
        }
        this._closeSseStream();
        this._httpSession.abort();
        this._sseSession.abort();
    }
}
