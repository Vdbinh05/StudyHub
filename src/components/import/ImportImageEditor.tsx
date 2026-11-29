"use client";

import * as React from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  ImagePlus,
  Loader2,
  RefreshCw,
  Trash2,
  ZoomIn,
} from "lucide-react";
import { toast } from "sonner";
import {
  ImageLightbox,
  type LightboxImageItem,
} from "@/components/media/ImageLightbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  createObjectUrlPool,
  type ObjectUrlPool,
} from "@/lib/import/object-url-pool";
import {
  computeSha256Hex,
  extractImageDimensionsFromBytes,
  optimizeImageForUpload,
  validateRasterImage,
} from "@/lib/media/validation";
import { cn } from "@/lib/utils";
import type { Locale } from "@/types/domain";
import type { ParsedMediaAttachment } from "@/types/import";

export interface ImportImageEditorProps {
  items: ParsedMediaAttachment[];
  maxItems: number;
  onChange: (next: ParsedMediaAttachment[]) => void;
  locale: Locale;
  slotLabel?: string;
  addLabel?: string;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
  onConfirmPlacement?: (mediaId: string) => void;
}

const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const FALLBACK_BLOB_PREFIX = "blob:studyhub-fallback/";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256FallbackHex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const withOneLen = bytes.length + 1;
  const padLen = (56 - (withOneLen % 64) + 64) % 64;
  const totalLen = withOneLen + padLen + 8;
  const buf = new Uint8Array(totalLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((val) => val.toString(16).padStart(8, "0"))
    .join("");
}

async function safeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.subtle?.digest === "function"
  ) {
    try {
      return await computeSha256Hex(bytes);
    } catch {
      // Fall back to deterministic pure-TS SHA-256
    }
  }
  return sha256FallbackHex(bytes);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function readFileAsBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error("Failed to read file bytes."));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("File read failed."));
    reader.readAsArrayBuffer(file);
  });
}

function extractClipboardImages(
  clipboardData: DataTransfer | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const entry = clipboardData.items[i];
      if (entry.kind === "file" && entry.type.startsWith("image/")) {
        const file = entry.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (
        file &&
        (file.type.startsWith("image/") ||
          /\.(png|jpe?g|webp|gif)$/i.test(file.name))
      ) {
        files.push(file);
      }
    }
  }
  return files;
}

function isRenderablePreviewUrl(url: string | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("blob:")) return true;
  if (SAFE_RASTER_DATA_URL_RE.test(trimmed)) return true;
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("/api/uploads/")
  );
}

function getAttachmentPreviewSrc(media: ParsedMediaAttachment): string | null {
  if (media.status === "broken") return null;
  const candidates = [
    media.thumbUrl && !media.thumbUrl.startsWith(FALLBACK_BLOB_PREFIX)
      ? media.thumbUrl
      : undefined,
    media.dataUrl,
    media.previewUrl,
    media.thumbUrl,
    media.previewPath,
  ];
  for (const c of candidates) {
    if (isRenderablePreviewUrl(c)) {
      return c!.trim();
    }
  }
  return null;
}

function makeManualAttachmentId(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return `manual-${globalThis.crypto.randomUUID()}`;
  }
  return `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function buildAttachmentFromFile(
  rawFile: File,
  pool: ObjectUrlPool,
): Promise<{ attachment?: ParsedMediaAttachment; error?: string }> {
  const rawBytes = await readFileAsBytes(rawFile);
  const validation = validateRasterImage(rawBytes, rawFile.name, rawFile.type);
  if (!validation.valid) {
    return { error: validation.message };
  }

  let fileToEncode = rawFile;
  let finalMime: string = validation.detectedMime;
  let finalExt: string = validation.extension;
  let width: number | null = null;
  let height: number | null = null;

  const rawDims = extractImageDimensionsFromBytes(rawBytes);
  width = rawDims?.width ?? null;
  height = rawDims?.height ?? null;

  try {
    const optimized = await optimizeImageForUpload(rawFile, {
      preserveOriginal: false,
    });
    fileToEncode = optimized.file;
    const optBytes = await readFileAsBytes(fileToEncode);
    const optValidation = validateRasterImage(
      optBytes,
      fileToEncode.name,
      fileToEncode.type,
    );
    if (optValidation.valid) {
      finalMime = optValidation.detectedMime;
      finalExt = optValidation.extension;
    }
    const optDims = extractImageDimensionsFromBytes(optBytes);
    width = optimized.width ?? optDims?.width ?? width;
    height = optimized.height ?? optDims?.height ?? height;
  } catch {
    // Keep validated original in non-canvas environments (e.g. jsdom)
  }

  const encodedBytes = await readFileAsBytes(fileToEncode);
  const contentHash = await safeSha256Hex(encodedBytes);
  const dataUrl = `data:${finalMime};base64,${bytesToBase64(encodedBytes)}`;
  const thumbUrl = pool.create(
    new Blob([Uint8Array.from(encodedBytes)], { type: finalMime }),
  );
  const safeName =
    validation.sanitizedFileName ||
    fileToEncode.name ||
    `image.${finalExt}`;
  const id = makeManualAttachmentId();

  return {
    attachment: {
      id,
      rId: id,
      fileName: safeName,
      mimeType: finalMime,
      ext: finalExt,
      byteLength: encodedBytes.byteLength,
      previewPath: `/manual-upload/${safeName}`,
      dataUrl,
      thumbUrl,
      contentHash,
      width,
      height,
      status: "valid",
      anchorType: "inline",
      ambiguous: false,
      alt: "",
    },
  };
}

export function ImportImageEditor({
  items,
  maxItems,
  onChange,
  locale,
  slotLabel,
  addLabel,
  compact = false,
  disabled = false,
  className,
  onConfirmPlacement,
}: ImportImageEditorProps) {
  const vi = locale !== "en";
  const addInputRef = React.useRef<HTMLInputElement>(null);
  const replaceInputRef = React.useRef<HTMLInputElement>(null);
  const replaceIndexRef = React.useRef<number | null>(null);
  const urlPoolRef = React.useRef<ObjectUrlPool | null>(null);
  const getUrlPool = React.useCallback((): ObjectUrlPool => {
    if (urlPoolRef.current === null) {
      urlPoolRef.current = createObjectUrlPool();
    }
    return urlPoolRef.current;
  }, []);

  const [isDragOver, setIsDragOver] = React.useState(false);
  const [isProcessing, setIsProcessing] = React.useState(false);
  const [failedSrcById, setFailedSrcById] = React.useState<Record<string, string>>(
    {},
  );
  const [lightboxState, setLightboxState] = React.useState<{
    open: boolean;
    index: number;
  }>({ open: false, index: 0 });

  React.useEffect(() => {
    return () => {
      urlPoolRef.current?.revokeAll();
    };
  }, []);

  const latestItemsRef = React.useRef(items);
  React.useEffect(() => {
    latestItemsRef.current = items;
  }, [items]);

  const handleIncomingFiles = React.useCallback(
    async (fileList: FileList | File[], replaceAtIndex: number | null = null) => {
      const files = Array.from(fileList);
      if (files.length === 0 || disabled) return;

      const current = latestItemsRef.current;
      const pool = getUrlPool();

      if (replaceAtIndex !== null) {
        if (replaceAtIndex < 0 || replaceAtIndex >= current.length) return;
        setIsProcessing(true);
        try {
          const result = await buildAttachmentFromFile(files[0], pool);
          if (result.error) {
            toast.error(result.error);
            return;
          }
          if (result.attachment) {
            const oldThumb = current[replaceAtIndex]?.thumbUrl;
            if (oldThumb) pool.revoke(oldThumb);

            const next = current.slice();
            next[replaceAtIndex] = {
              ...result.attachment,
              ambiguous: false,
              anchorType: "inline",
              status: "valid",
              errorReason: undefined,
            };
            latestItemsRef.current = next;
            onChange(next);
          }
        } finally {
          setIsProcessing(false);
          replaceIndexRef.current = null;
        }
        return;
      }

      const remaining = Math.max(0, maxItems - current.length);
      if (remaining === 0) {
        toast.error(
          vi
            ? `Chỉ có thể đính kèm tối đa ${maxItems} ảnh cho mục này.`
            : `Maximum of ${maxItems} image(s) allowed here.`,
        );
        return;
      }

      setIsProcessing(true);
      try {
        const added: ParsedMediaAttachment[] = [];
        for (const file of files.slice(0, remaining)) {
          const result = await buildAttachmentFromFile(file, pool);
          if (result.error) {
            toast.error(result.error);
          } else if (result.attachment) {
            added.push(result.attachment);
          }
        }
        if (added.length > 0) {
          const next = [...current, ...added];
          latestItemsRef.current = next;
          onChange(next);
        }
      } finally {
        setIsProcessing(false);
      }
    },
    [disabled, getUrlPool, maxItems, onChange, vi],
  );

  const handleReorder = (idx: number, delta: -1 | 1) => {
    if (disabled) return;
    const target = idx + delta;
    if (target < 0 || target >= items.length) return;
    const next = items.slice();
    [next[idx], next[target]] = [next[target], next[idx]];
    onChange(next);
  };

  const handleDelete = (idx: number) => {
    if (disabled) return;
    const target = items[idx];
    if (target?.thumbUrl) {
      urlPoolRef.current?.revoke(target.thumbUrl);
    }
    onChange(items.filter((_, i) => i !== idx));
  };

  const handleConfirmFloating = (idx: number) => {
    if (disabled) return;
    const target = items[idx];
    if (!target) return;
    const next = items.map((m, i) =>
      i === idx ? { ...m, anchorType: "inline" as const, ambiguous: false } : m,
    );
    onChange(next);
    onConfirmPlacement?.(target.id);
  };

  const triggerReplace = (idx: number) => {
    if (disabled || isProcessing) return;
    replaceIndexRef.current = idx;
    replaceInputRef.current?.click();
  };

  const lightboxGallery = React.useMemo<{
    images: LightboxImageItem[];
    indexById: Map<string, number>;
  }>(() => {
    const gallery: LightboxImageItem[] = [];
    const indexById = new Map<string, number>();
    for (const item of items) {
      const src = getAttachmentPreviewSrc(item);
      if (!src || failedSrcById[item.id] === src) continue;
      indexById.set(item.id, gallery.length);
      gallery.push({
        id: item.id,
        src,
        alt: item.alt || item.fileName,
        caption: item.fileName,
        width: item.width,
        height: item.height,
      });
    }
    return { images: gallery, indexById };
  }, [items, failedSrcById]);

  const openLightboxFor = (itemId: string) => {
    const idx = lightboxGallery.indexById.get(itemId);
    if (idx === undefined) return;
    setLightboxState({ open: true, index: idx });
  };

  const addButtonText =
    addLabel ??
    (slotLabel
      ? vi
        ? `Thêm ảnh (${slotLabel})`
        : `Add image (${slotLabel})`
      : vi
        ? "Thêm ảnh"
        : "Add image");

  return (
    <div
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        if (disabled) return;
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length) {
          void handleIncomingFiles(e.dataTransfer.files, null);
        }
      }}
      onPaste={(e) => {
        if (disabled) return;
        const pasted = extractClipboardImages(e.clipboardData);
        if (pasted.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          void handleIncomingFiles(pasted, null);
        }
      }}
      className={cn(
        "w-full max-w-full min-w-0 space-y-2 overflow-hidden rounded-lg border border-dashed transition-colors",
        isDragOver
          ? "border-primary bg-accent/50"
          : "border-border/80 bg-background/70",
        compact ? "p-2" : "p-2.5",
        className,
      )}
    >
      <input
        ref={addInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/*"
        multiple={maxItems > 1}
        disabled={disabled || isProcessing}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleIncomingFiles(e.target.files, null);
          }
          e.target.value = "";
        }}
        className="sr-only"
        aria-label={addButtonText}
      />

      <input
        ref={replaceInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/*"
        multiple={false}
        disabled={disabled || isProcessing}
        onChange={(e) => {
          const targetIdx = replaceIndexRef.current;
          if (e.target.files?.length && targetIdx !== null) {
            void handleIncomingFiles(e.target.files, targetIdx);
          }
          e.target.value = "";
        }}
        className="sr-only"
        aria-label={vi ? "Chọn ảnh thay thế" : "Choose replacement image"}
      />

      {items.length > 0 && (
        <div className="grid min-w-0 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))]">
          {items.map((item, idx) => {
            const isBroken = item.status === "broken";
            const isFloating =
              !isBroken && (Boolean(item.ambiguous) || item.anchorType === "floating");
            const thumbSrc = getAttachmentPreviewSrc(item);
            const isImageBrokenRender =
              isBroken || !thumbSrc || failedSrcById[item.id] === thumbSrc;

            return (
              <div
                key={item.id}
                className={cn(
                  "flex min-w-0 flex-col gap-2 rounded-lg border p-2.5 text-xs",
                  isBroken
                    ? "border-destructive/50 bg-destructive-subtle/40"
                    : isFloating
                      ? "border-warning/60 bg-warning-subtle/40"
                      : "border-border bg-muted/30",
                )}
              >
                <div className={cn("flex min-w-0 gap-2", compact ? "items-start" : "flex-col")}>
                  {!isImageBrokenRender && thumbSrc ? (
                    <button
                      type="button"
                      onClick={() => openLightboxFor(item.id)}
                      aria-label={
                        vi
                          ? `Phóng to ảnh ${item.fileName}`
                          : `Zoom image ${item.fileName}`
                      }
                      className={cn("group relative flex min-h-11 min-w-11 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", !compact && "w-full")}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={thumbSrc}
                        alt={item.alt || item.fileName}
                        loading="lazy"
                        decoding="async"
                        onError={() =>
                          setFailedSrcById((prev) => ({
                            ...prev,
                            [item.id]: thumbSrc,
                          }))
                        }
                        className={cn(
                          "object-contain bg-background",
                          compact ? "h-14 w-20" : "h-28 w-full",
                        )}
                      />
                      <span
                        aria-hidden="true"
                        className="absolute right-1 bottom-1 inline-flex items-center rounded bg-background/90 p-0.5 text-foreground shadow-xs opacity-90 group-hover:opacity-100"
                      >
                        <ZoomIn className="size-3" />
                      </span>
                    </button>
                  ) : (
                    <div
                      className={cn(
                        "flex shrink-0 flex-col items-center justify-center rounded-md border border-destructive/30 bg-background/80 text-destructive",
                        compact ? "h-14 w-20" : "h-28 w-full",
                      )}
                    >
                      <ImageOff className="size-5" aria-hidden="true" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <p
                      className="truncate font-medium text-foreground"
                      title={item.fileName}
                    >
                      {item.fileName}
                    </p>
                    {item.width && item.height ? (
                      <p className="text-[11px] tabular-nums text-muted-foreground">
                        {item.width}×{item.height}px
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-1">
                      {isBroken && (
                        <Badge variant="destructive" className="text-[10px]">
                          <AlertCircle className="size-3" aria-hidden="true" />
                          <span>{vi ? "Ảnh lỗi" : "Broken"}</span>
                        </Badge>
                      )}
                      {isFloating && (
                        <Badge variant="warning" className="text-[10px]">
                          <AlertTriangle className="size-3" aria-hidden="true" />
                          <span>{vi ? "Vị trí nổi" : "Floating"}</span>
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>

                {isBroken && item.errorReason && (
                  <p className="break-words text-[11px] leading-snug text-destructive">
                    {item.errorReason}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {items.length > 1 && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        disabled={disabled || idx === 0}
                        onClick={() => handleReorder(idx, -1)}
                        aria-label={vi ? "Di chuyển sang trái" : "Move left"}
                        title={vi ? "Sang trái" : "Move left"}
                        className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                      >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        disabled={disabled || idx === items.length - 1}
                        onClick={() => handleReorder(idx, 1)}
                        aria-label={vi ? "Di chuyển sang phải" : "Move right"}
                        title={vi ? "Sang phải" : "Move right"}
                        className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                      >
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      </Button>
                    </>
                  )}

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled || isProcessing}
                    onClick={() => triggerReplace(idx)}
                    aria-label={
                      vi
                        ? `Thay thế ảnh ${item.fileName}`
                        : `Replace image ${item.fileName}`
                    }
                    className="min-h-11 gap-1 px-2.5 text-xs sm:min-h-9"
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    <span>{vi ? "Thay ảnh" : "Replace"}</span>
                  </Button>

                  {isFloating && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={disabled}
                      onClick={() => handleConfirmFloating(idx)}
                      aria-label={
                        vi ? "Xác nhận vị trí ảnh" : "Confirm placement"
                      }
                      className="min-h-11 gap-1 px-2.5 text-xs sm:min-h-9"
                    >
                      <Check className="size-3.5" aria-hidden="true" />
                      <span>{vi ? "Xác nhận" : "Confirm"}</span>
                    </Button>
                  )}

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={disabled}
                    onClick={() => handleDelete(idx)}
                    aria-label={
                      vi
                        ? `Xóa ảnh ${item.fileName}`
                        : `Delete image ${item.fileName}`
                    }
                    title={vi ? "Xóa ảnh" : "Delete image"}
                    className="ml-auto min-h-11 min-w-11 text-destructive hover:bg-destructive/15 hover:text-destructive sm:min-h-9 sm:min-w-9"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {items.length < maxItems && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || isProcessing}
            onClick={() => addInputRef.current?.click()}
            className="min-h-11 gap-1.5 px-3 text-xs sm:min-h-9"
          >
            {isProcessing ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ImagePlus className="size-3.5" aria-hidden="true" />
            )}
            <span>{addButtonText}</span>
          </Button>
          <span className="text-[11px] text-muted-foreground">
            {vi
              ? `Kéo thả hoặc dán Ctrl+V (${items.length}/${maxItems})`
              : `Drop or Ctrl+V (${items.length}/${maxItems})`}
          </span>
        </div>
      )}

      {lightboxGallery.images.length > 0 && (
        <ImageLightbox
          open={lightboxState.open}
          onOpenChange={(open) =>
            setLightboxState((prev) => ({ ...prev, open }))
          }
          images={lightboxGallery.images}
          initialIndex={lightboxState.index}
          locale={locale}
        />
      )}
    </div>
  );
}
