import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Icon } from '../icons.tsx'
import { fileUrl, saveUrl, sizeWords, smallUrl } from './item.ts'

/** What is shown: an item of the wall, or a picture kept for a list, whose weight is not known here. */
export type Picture = { id: string; file: string; small: string; w: number; h: number; name: string; size?: number; /** A short video that loops without sound, in place of a picture. */ video?: boolean }

/**
 * A picture at its full size, over the whole window. The small picture shows at once and the
 * original comes in over it; without the server the small one is all there is. The arrow keys
 * step through the pictures, where there are others to step to.
 */
export function Lightbox({ item, onClose, onStep }: { item: Picture; onClose: () => void; onStep?: (by: -1 | 1) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const small = item.small ? smallUrl(item.small) : ''
  const noOriginal = failed === item.id
  const known = item.w > 0 && item.h > 0
  const style = { ...(known ? { '--ratio': item.w / item.h, maxWidth: item.w } : {}), backgroundImage: small ? `url(${small})` : undefined } as CSSProperties
  return (
    <dialog
      ref={dialog}
      className="v-light"
      aria-label={item.name}
      onClose={onClose}
      onClick={(event) => {
        if (!(event.target as Element).closest('a, button')) dialog.current?.close()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') onStep?.(-1)
        else if (event.key === 'ArrowRight') onStep?.(1)
      }}
    >
      <p className="v-light-bar">
        <span className="v-light-name">
          {item.name}
          <span className="dim">
            {known ? ` · ${item.w}×${item.h}` : ''}
            {item.size === undefined ? '' : ` · ${sizeWords(item.size)}`}
            {noOriginal ? ' · the full size needs the server' : ''}
          </span>
        </span>
        <a href={saveUrl(item.file)} download={item.name} aria-label="Download the original">
          <Icon name="download" />
        </a>
        <button type="button" aria-label="Close" autoFocus onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </p>
      {item.video ? (
        <video key={item.id} className={known ? 'v-light-pic sized' : 'v-light-pic'} src={fileUrl(item.file)} style={style} autoPlay loop muted playsInline />
      ) : (
        <img
          key={item.id}
          className={known ? 'v-light-pic sized' : 'v-light-pic'}
          src={noOriginal && small ? small : fileUrl(item.file)}
          alt=""
          draggable={false}
          style={style}
          onError={() => setFailed(item.id)}
        />
      )}
    </dialog>
  )
}
