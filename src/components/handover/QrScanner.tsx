'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Device = { deviceId: string; label: string };
const REAR = /back|rear|environment|trás|arrière/i;
const STORE = 'handover-camera';

/**
 * Camera QR reader for the handover desk. Starts on the rear camera (facingMode environment),
 * lets staff choose another camera (remembered on this device), and stops after the first code
 * it reads so one QR is never submitted twice.
 */
export default function QrScanner({ onScan, disabled }: { onScan: (text: string) => void; disabled?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const handled = useRef(false);
  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceId, setDeviceId] = useState('');

  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    setOn(false);
  }, []);
  // Released when the screen changes; the reader also stops itself after the first code it reads.
  useEffect(() => stop, [stop]);

  async function start(chosen = deviceId) {
    const video = videoRef.current;
    if (!video || disabled) return;
    setNote('');
    setStarting(true);
    handled.current = false;
    stop();
    try {
      const { BrowserQRCodeReader } = await import('@zxing/browser');
      const reader = new BrowserQRCodeReader();
      const onResult = (found: { getText(): string } | undefined) => {
        const text = found?.getText();
        if (!text || handled.current) return;
        handled.current = true;
        stop();
        onScan(text);
      };
      const controls = chosen
        ? await reader.decodeFromVideoDevice(chosen, video, onResult)
        : await reader.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' } } }, video, onResult);
      stopRef.current = () => controls.stop();
      setOn(true);
      // Camera names are only readable after permission was granted.
      const list = (await BrowserQRCodeReader.listVideoInputDevices()).map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
      setDevices(list);
      if (!chosen) {
        const saved = localStorage.getItem(STORE);
        const current = (video.srcObject as MediaStream | null)?.getVideoTracks()[0]?.getSettings().deviceId;
        setDeviceId(list.find((d) => d.deviceId === saved)?.deviceId ?? current ?? list.find((d) => REAR.test(d.label))?.deviceId ?? '');
      }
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
