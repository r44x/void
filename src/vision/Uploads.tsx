import { useOnline } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { dropUpload, useUploads } from './uploads.ts'

/** The files on their way to the server for one place: the wall (''), or a list by its id. Nothing when there are none. */
export function Uploads({ where = '' }: { where?: string }) {
  const uploads = useUploads(where)
  const online = useOnline()
  if (uploads.length === 0) return null
  return (
    <ul className="v-uploads" aria-label="Files on their way to the server">
      {uploads.map((upload) => (
        <li key={upload.id} className={upload.state === 'failed' ? 'failed' : undefined}>
          <Icon name="upload" className="dim" />
          <span className="v-up-name">{upload.name}</span>
          <span className={upload.state === 'failed' ? 'v-up-state warn' : 'v-up-state dim'}>
            {upload.state === 'failed'
              ? upload.error
              : upload.state === 'sending'
                ? `${Math.floor((upload.sent / Math.max(1, upload.size)) * 100)}%`
                : online
                  ? 'waiting'
                  : 'waiting for the server'}
          </span>
          <button type="button" onClick={() => dropUpload(upload.id)}>
            {upload.state === 'failed' ? 'dismiss' : 'cancel'}
          </button>
          {upload.state !== 'failed' && (
            <span className="v-up-line">
              <span style={{ transform: `scaleX(${upload.size > 0 ? upload.sent / upload.size : 0})` }} />
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
