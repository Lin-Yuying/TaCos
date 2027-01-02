"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Maximize2, Minus, Plus, X } from "lucide-react";
import { createContext, useRef, useState, type PointerEvent } from "react";
import { imagePreviewUrl } from "@/lib/image-preview-url";

export const DailyPaperFigureContext = createContext(false);

const TOOL = "inline-grid size-9 place-items-center rounded-md text-white hover:bg-white/20 focus-visible:outline-2 disabled:opacity-40";

export function DailyPaperFigure({ src, alt }: {src: string; alt: string}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const image = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; baseX: number; baseY: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const title = alt || "Paper figure";

  function bound(x: number, y: number, scale: number) {
    const img = image.current, area = stage.current;
    if (!img || !area || scale <= 1) return { x: 0, y: 0 };
    const maxX = Math.max(0, (img.offsetWidth * scale - area.clientWidth) / 2);
    const maxY = Math.max(0, (img.offsetHeight * scale - area.clientHeight) / 2);
    return { x: Math.max(-maxX, Math.min(x,maxX)), y: Math.max(-maxY, Math.min(y,maxY)) };
  }
  function adjust(next: number) {
    const scale = Math.max(1, Math.min(4,next));
    setZoom(scale);
    setOffset(bound(offset.x,offset.y,scale));
  }
  function end(event: PointerEvent<HTMLImageElement>) {
    if (event.pointerId !== drag.current?.id) return;
    drag.current = null;
    setDragging(false);
  }

  if (failed === src) return <a href={src} target="_blank" rel="noreferrer" className="text-small text-accent underline">Open original image</a>;
  return <Dialog.Root open={open} onOpenChange={next => {
    setOpen(next);
    if (next) { setZoom(1); setOffset({x:0,y:0}); drag.current=null; setDragging(false); }
  }}>
    <div className="group/figure relative inline-block max-w-full align-top">
      <img src={imagePreviewUrl(src)} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
        className="block max-h-[520px] max-w-full rounded-lg border border-border bg-elevated object-contain"
        onLoad={() => setLoaded(src)} onError={() => setFailed(src)} />
      {loaded === src && <Dialog.Trigger asChild>
        <button ref={trigger} type="button" aria-label={`Enlarge ${title}`} title="Enlarge image"
          className="absolute inset-0 grid cursor-zoom-in content-start justify-end rounded-lg p-2 focus-visible:outline-2">
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-md bg-black/70 text-white opacity-0 transition-opacity group-hover/figure:opacity-100 group-focus-within/figure:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
            <Maximize2 size={16} />
          </span>
        </button>
      </Dialog.Trigger>}
    </div>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/80" />
      <Dialog.Content aria-describedby={undefined}
        className="fixed inset-3 z-[91] flex min-h-0 flex-col text-white focus:outline-none sm:inset-6"
        onEscapeKeyDown={event => event.stopPropagation()}
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({preventScroll:true}); }}>
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        <div className="flex shrink-0 justify-end gap-1 pb-2">
          <button type="button" className={TOOL} aria-label="Zoom out" disabled={zoom<=1} onClick={()=>adjust(zoom-.5)}><Minus size={18} /></button>
          <button type="button" className="min-w-14 rounded-md px-2 text-small tabular-nums hover:bg-white/20" aria-label="Reset zoom" title="Reset zoom" onClick={()=>adjust(1)}>{Math.round(zoom*100)}%</button>
          <button type="button" className={TOOL} aria-label="Zoom in" disabled={zoom>=4} onClick={()=>adjust(zoom+.5)}><Plus size={18} /></button>
          <Dialog.Close className={TOOL} aria-label="Close image"><X size={18} /></Dialog.Close>
        </div>
        <div ref={stage} data-paper-figure-stage className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden overscroll-contain"
          onClick={event => { if (event.target===event.currentTarget) setOpen(false); }}
          onWheel={event => { if (event.deltaY) adjust(zoom + (event.deltaY<0?.25:-.25)); }}>
          <img ref={image} src={src} alt={alt} referrerPolicy="no-referrer" draggable={false}
            className={`max-h-full max-w-full select-none object-contain ${zoom>1?(dragging?"cursor-grabbing touch-none":"cursor-grab touch-none"):"cursor-default"}`}
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }}
            onPointerDown={event => {
              if (zoom<=1 || event.button!==0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = {id:event.pointerId,x:event.clientX,y:event.clientY,baseX:offset.x,baseY:offset.y};
              setDragging(true);
            }}
            onPointerMove={event => {
              const active=drag.current;
              if (active?.id===event.pointerId) setOffset(bound(active.baseX+event.clientX-active.x,active.baseY+event.clientY-active.y,zoom));
            }}
            onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} />
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
