'use client';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { Slider } from '@/components/ui/slider';
import { ErrorAlert } from '@/components/error-alert';
import { useCallback, useRef, useState } from 'react';

type Point = { x: number; y: number };

function clamp(value: number, max: number) {
  return Math.max(0, Math.min(value, max));
}

export function AvatarCrop({
  file,
  onCancel,
  onConfirm,
  onRestoreFocus,
  title = 'Crop profile photo',
  confirmLabel = 'Save photo',
}: {
  file: File;
  onCancel: () => void;
  onConfirm: (file: File) => void;
  onRestoreFocus: () => void;
  title?: string;
  confirmLabel?: string;
}) {
  const image = useRef<HTMLImageElement>(null);
  const drag = useRef<{ id: number; start: Point; offset: Point } | null>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Point | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const side = Math.min(dimensions.width, dimensions.height) / zoom;
  const maxX = dimensions.width - side;
  const maxY = dimensions.height - side;
  const crop = {
    x: clamp(offset?.x ?? maxX / 2, maxX),
    y: clamp(offset?.y ?? maxY / 2, maxY),
  };

  const attachPhoto = useCallback(
    (photo: HTMLImageElement | null) => {
      if (!photo) return;
      image.current = photo;
      const url = URL.createObjectURL(file);
      photo.src = url;
      return () => {
        image.current = null;
        URL.revokeObjectURL(url);
      };
    },
    [file],
  );

  function changeZoom(nextZoom: number) {
    const nextSide = Math.min(dimensions.width, dimensions.height) / nextZoom;
    const delta = (side - nextSide) / 2;
    setOffset({
      x: clamp(crop.x + delta, dimensions.width - nextSide),
      y: clamp(crop.y + delta, dimensions.height - nextSide),
    });
    setZoom(nextZoom);
  }

  function saveCrop() {
    if (!image.current || !side || saving) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    const context = canvas.getContext('2d');
    if (!context) {
      setError('Could not crop this photo. Try another image.');
      return;
    }
    setSaving(true);
    setError('');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      image.current,
      crop.x,
      crop.y,
      side,
      side,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          setSaving(false);
          setError('Could not crop this photo. Try another image.');
          return;
        }
        onConfirm(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      },
      'image/jpeg',
      0.9,
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-1.5rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">
          Move and zoom the photo to choose what appears in your avatar.
        </DialogDescription>
        <div
          className="avatar-crop-area"
          tabIndex={0}
          aria-label="Photo position. Drag or use arrow keys to move the photo."
          onKeyDown={(event) => {
            if (!side) return;
            const dx =
              Number(event.key === 'ArrowLeft') -
              Number(event.key === 'ArrowRight');
            const dy =
              Number(event.key === 'ArrowUp') -
              Number(event.key === 'ArrowDown');
            if (!dx && !dy) return;
            event.preventDefault();
            setOffset({
              x: clamp(crop.x + (dx * side) / 20, maxX),
              y: clamp(crop.y + (dy * side) / 20, maxY),
            });
          }}
          onPointerDown={(event) => {
            if (!side || drag.current || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              id: event.pointerId,
              start: { x: event.clientX, y: event.clientY },
              offset: crop,
            };
          }}
          onPointerMove={(event) => {
            const active = drag.current;
            if (active?.id !== event.pointerId) return;
            const scale = side / event.currentTarget.clientWidth;
            setOffset({
              x: clamp(
                active.offset.x - (event.clientX - active.start.x) * scale,
                maxX,
              ),
              y: clamp(
                active.offset.y - (event.clientY - active.start.y) * scale,
                maxY,
              ),
            });
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          {/* The local file is rendered at the same scale used to export the crop. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={attachPhoto}
            alt=""
            draggable={false}
            hidden={!side}
            style={
              side
                ? {
                    width: `${(100 * dimensions.width) / side}%`,
                    height: `${(100 * dimensions.height) / side}%`,
                    left: `${(-100 * crop.x) / side}%`,
                    top: `${(-100 * crop.y) / side}%`,
                  }
                : undefined
            }
            onLoad={(event) =>
              setDimensions({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
            onError={() =>
              setError(
                'Could not open this photo. Choose another JPEG, PNG, or WebP image.',
              )
            }
          />
        </div>
        <div className="grid gap-2">
          <span id="avatar-zoom-label">Zoom</span>
          <Slider
            aria-labelledby="avatar-zoom-label"
            min={1}
            max={3}
            step={0.01}
            value={[zoom]}
            disabled={!side || saving}
            onValueChange={([value]) => changeZoom(value)}
          />
        </div>
        {error && <ErrorAlert message={error} />}
        <DialogFooter className="avatar-crop-actions">
          <Button
            variant="ghost"
            type="button"
            disabled={saving}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            className="primary"
            disabled={!side || saving}
            onClick={saveCrop}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
