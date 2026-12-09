'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { decodeLuminance, luminanceOf } from './qr-decode';

type Device = { deviceId: string; label: string };
type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
const REAR = /back|rear|environment|trás|arrière/i;
const STORE = 'handover-camera';
const FRAME_MS = 200;
const MAX_SIDE = 720;

/** The browser's own QR detector when it has one (Chrome on Android, macOS); else null. */
async function nativeDetector(): Promise<Detector | null> {
  const BD = (globalThis as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (!BD) return null;
  try {
    const formats = (await BD.getSupportedFormats?.()) ?? [];
    return formats.includes('qr_code') ? new BD({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

/**
 * Camera QR reader for the handover desk. Starts on the rear camera (facingMode environment),
 * lets staff choose another camera (remembered on this device), reads a few frames a second
 * (native BarcodeDetector, else zxing in four orientations: qr-decode.ts) and stops after the
 * first code it reads, so one QR is never submitted twice.
 */
export default function QrScanner({ onScan, disabled }: { onScan: (text: string) => void; disabled?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const handled = useRef(false);
  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceId, setDeviceId] = useState('');

  const release = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);
  const stop = useCallback(() => { release(); setOn(false); }, [release]);
  // Released when the screen changes.
  useEffect(() => release, [release]);

  async function start(chosen = deviceId) {
    const video = videoRef.current;
    if (!video || disabled) return;
    setNote('');
    setStarting(true);
    handled.current = false;
    release();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: chosen ? { deviceId: { exact: chosen } } : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      streamRef.current = stream;
      video.srcObject = stream;
      await video.play();
      setOn(true);
      // Camera names are only readable after permission was granted.
      const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
      setDevices(list);
      if (!chosen) {
        const saved = localStorage.getItem(STORE);
        const current = stream.getVideoTracks()[0]?.getSettings().deviceId;
        setDeviceId(list.find((d) => d.deviceId === saved)?.deviceId ?? current ?? list.find((d) => REAR.test(d.label))?.deviceId ?? '');
      }
      const detector = await nativeDetector();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const tick = async () => {
        if (handled.current || streamRef.current !== stream) return;
        let text: string | null = null;
        try {
          if (video.readyState >= 2 && video.videoWidth > 0) {
            if (detector) {
              text = (await detector.detect(video))[0]?.rawValue ?? null;
            } else if (ctx) {
              const k = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
              canvas.width = Math.round(video.videoWidth * k);
              canvas.height = Math.round(video.videoHeight * k);
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              text = decodeLuminance(luminanceOf(img.data, img.width, img.height), img.width, img.height);
            }
          }
        } catch {
          text = null;
        }
        if (text && !handled.current) {
          handled.current = true;
          stop();
          onScan(text);
          return;
        }
        if (streamRef.current === stream) timerRef.current = window.setTimeout(() => { void tick(); }, FRAME_MS);
      };
      void tick();
    } catch {
      setNote('The camera could not be started. Allow camera access in the browser, or search by customer email.');
      stop();
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="stack stack--sm">
      <div className="ho-camera" data-on={on ? 'true' : 'false'}>
        <video ref={videoRef} className="ho-camera__video" muted playsInline aria-label="Camera view for scanning the ticket QR code" />
        {on && <span className="ho-camera__frame" aria-hidden="true" />}
        {!on && (
          <button type="button" className="btn btn--primary ho-camera__start" onClick={() => { void start(); }} disabled={disabled || starting}>
            <span aria-hidden="true">📷</span> {starting ? 'Starting camera…' : 'Scan Ticket QR Code'}
          </button>
        )}
      </div>
      {on && (
        <div className="ho-row">
          {devices.length > 1 && (
            <label className="field ho-grow">
              <span>Camera</span>
              <select value={deviceId} onChange={(e) => { setDeviceId(e.target.value); localStorage.setItem(STORE, e.target.value); void start(e.target.value); }}>
                {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}{REAR.test(d.label) ? ' (rear)' : ''}</option>)}
              </select>
            </label>
          )}
          <button type="button" className="btn btn--ghost" onClick={stop}>Stop camera</button>
        </div>
      )}
      {note && <p className="banner banner--err" role="alert">{note}</p>}
    </div>
  );
}
