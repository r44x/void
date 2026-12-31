import { useState, type FormEvent } from 'react'
import { saveTmdbKey, useTmdbKey } from '../culture.ts'

/**
 * The one thing Culture needs setting up: the key TMDB asks of whoever looks films up with it.
 * The server keeps it and never hands it back; a device only learns how it ends.
 */
export function CultureSettings() {
  const key = useTmdbKey()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = key?.tmdb.set === true

  const save = async (next: string) => {
    setBusy(true)
    setError('')
    const outcome = await saveTmdbKey(next)
    setBusy(false)
    if (!outcome.ok) return setError(outcome.error)
    setValue('')
    setEditing(false)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (value.trim() && !busy) void save(value.trim())
  }

  return (
    <section id="culture">
      <h2>
        <span>Culture</span>
        <span>films, series and books</span>
      </h2>
      <dl>
        <div className="row key-row">
          <dt>TMDB key</dt>
          <dd>
            {key === undefined ? (
              <span className="dim">asking the server…</span>
            ) : key === null ? (
              <span className="dim">the server is out of reach</span>
            ) : set && !editing ? (
              <span className="with-action">
                <span>
                  set <span className="dim">· ends in {key.tmdb.hint}</span>
                </span>
                <span className="key-actions">
                  <button type="button" className="action" disabled={busy} onClick={() => setEditing(true)}>
                    change
                  </button>
                  <button type="button" className="action" disabled={busy} onClick={() => void save('')}>
                    remove
                  </button>
                </span>
              </span>
            ) : (
              <form className="key-form" onSubmit={submit}>
                <input
                  aria-label="TMDB key"
                  placeholder="paste the key here"
                  value={value}
                  maxLength={600}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  onChange={(event) => setValue(event.currentTarget.value)}
                />
                <button type="submit" className="action" disabled={busy || value.trim() === ''} aria-busy={busy}>
                  {busy ? 'checking…' : 'save'}
                </button>
                {editing && (
                  <button type="button" className="action" disabled={busy} onClick={() => (setEditing(false), setValue(''), setError(''))}>
                    cancel
                  </button>
                )}
              </form>
            )}
          </dd>
        </div>
        <div className="row">
          <dt>books</dt>
          <dd>
            Open Library <span className="dim">· no key needed</span>
          </dd>
        </div>
      </dl>
      {error && (
        <p className="warn hint" role="alert">
          {error}
        </p>
      )}
      <p className="dim hint">
        Films and series are looked up at{' '}
        <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer">
          TMDB
        </a>
        , which gives a free key to anyone with an account there: in your TMDB account settings, under API, copy the "API Key" or the longer "API Read Access Token". The key is
        kept on the server and is checked with TMDB when you save it.
      </p>
    </section>
  )
}
