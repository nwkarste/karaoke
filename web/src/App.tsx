import { useCallback, useMemo, useRef, useState } from 'react';
import { Controls } from './components/Controls';
import { Diagnostics } from './components/Diagnostics';
import { EditBar } from './components/EditBar';
import { LyricsEditor } from './components/LyricsEditor';
import { LyricsPanel } from './components/LyricsPanel';
import { PitchStrip } from './components/PitchStrip';
import { Readout } from './components/Readout';
import { Score } from './components/Score';
import { SessionQR } from './components/SessionQR';
import { YouTubeAdd } from './components/YouTubeAdd';
import { noteAt, transposeRef, type Reference } from './reference';
import {
  createSong,
  deleteSong,
  getSong,
  listSongs,
  type Song,
  type LyricLine,
} from './api';
import { useEditMode } from './hooks/useEditMode';
import { useLyricsHighlight } from './hooks/useLyricsHighlight';
import { usePlayback } from './hooks/usePlayback';
import { useSession } from './hooks/useSession';
import { useYouTubeJobs } from './hooks/useYouTubeJobs';
import { derivePhoneUrl } from './session';

export default function App() {
  const [ref, setRef] = useState<Reference | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDiag, setShowDiag] = useState(false);
  // Mic monitor volume (0..1); 0 = silent, >0 = hear yourself on speakers.
  const [monitorVolume, setMonitorVolume] = useState(0);
  // Octave (semitone shift of the reference), remembered across sessions.
  // A stored value always wins, like volume; clamped to the slider range.
  const [transpose, setTranspose] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.octave');
      if (stored !== null) {
        const n = parseInt(stored, 10);
        if (!Number.isNaN(n)) return Math.min(24, Math.max(-24, n));
      }
    } catch {
      /* ignore */
    }
    return 0;
  });
  // t_song = t_track + offset; remembered across sessions like volume.
  // The offset only compensates mic-vs-track lag, so it lives in -2..0s;
  // a stored value outside that range (from before the range was narrowed)
  // is clamped back into it.
  const [offset, setOffset] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.offset');
      if (stored !== null) {
        const n = parseFloat(stored);
        if (!Number.isNaN(n)) return Math.min(0, Math.max(-2, n));
      }
    } catch {
      /* ignore */
    }
    return 0;
  });
  // Backing-track volume (0..1), remembered across sessions.
  const [volume, setVolume] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.volume');
      if (stored !== null) return Math.min(1, Math.max(0, parseFloat(stored) || 1));
    } catch {
      /* ignore */
    }
    return 1;
  });
  const [serverUrl, setServerUrl] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.serverUrl');
      if (stored) return stored;
    } catch {
      /* ignore */
    }
    // Served by the karaoke server (which hosts web/dist)? Default the Server
    // URL to this origin so you don't have to type it — and can't mix up
    // http/https. A stored value always wins.
    try {
      const { protocol, origin } = window.location;
      if (protocol === 'http:' || protocol === 'https:') return origin;
    } catch {
      /* ignore */
    }
    return '';
  });
  // The URL phones scan to join: plain HTTP (no mic, so no cert). Defaults to
  // a derivation of the server URL; editable in the QR card. A stored value
  // always wins, so an edited LAN IP survives a page reload (the derived
  // default is only right when the host page is already served on the LAN IP).
  const [phoneBaseUrl, setPhoneBaseUrl] = useState(() => {
    try {
      const stored = localStorage.getItem('karaoke.phoneBaseUrl');
      if (stored) return stored;
    } catch {
      /* ignore */
    }
    return derivePhoneUrl(serverUrl);
  });
  const [songs, setSongs] = useState<Song[]>([]);
  const [serverSong, setServerSong] = useState<Song | null>(null);
  const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);

  const lyricsRef = useRef<HTMLDivElement | null>(null);

  // The reference as it should be sung: the loaded reference shifted by the
  // user's key transposition (e.g. -12 to sing an octave below the artist).
  const effRef = useMemo(
    () => (ref ? transposeRef(ref, transpose) : null),
    [ref, transpose],
  );

  // activeRef is derived below from the edit hook's output, which depends on
  // the playback hook's pos — the ref + getter below breaks that cycle.
  const activeRefRef = useRef<Reference | null>(null);

  // Stable error setter for hooks (a fresh closure per render would re-arm
  // their effects on every App render).
  const setErrorStable = useCallback((msg: string) => setError(msg), []);

  // --- Playback engine: mic, track, RAF loop, pos/score/playing state.
  const {
    playing,
    trackLoading,
    pos,
    countdown,
    latest,
    score,
    finished,
    diag,
    pointsRef,
    posRef,
    play,
    stop,
    seek,
    restart,
    startCountdown,
    loadTrackFor,
    resetForNewSong,
  } = usePlayback({
    ref,
    getActiveRef: () => activeRefRef.current,
    lyrics,
    serverUrl,
    offset,
    monitorVolume,
    showDiag,
    volume,
    onError: setErrorStable,
  });

  // --- Edit mode: state + note/lyric editing + save live in useEditMode.
  const {
    editing,
    editableLyrics,
    selectedLyrics,
    setSelectedLyrics,
    lyricShift,
    setLyricShift,
    lyricFind,
    setLyricFind,
    lyricReplace,
    setLyricReplace,
    editTitle,
    setEditTitle,
    editArtist,
    setEditArtist,
    selected,
    lockAxis,
    noteClipboard,
    isDirty,
    past,
    future,
    editRef,
    startEditing,
    stopEditing,
    handleNotesChange,
    handleGestureEnd,
    copyNotes,
    pasteNotes,
    handleSelectionChange,
    updateLyricLine,
    deleteLyricLine,
    addLyricLine,
    shiftSelectedLyrics,
    replaceLyricText,
    addNote,
    deleteNote,
    undo,
    redo,
    saveReference,
  } = useEditMode({

    ref,
    transpose,
    posRef,
    lyrics,
    serverSong,
    serverUrl,
    setRef,
    setLyrics,
    setSongs,
    setServerSong,
    setError: (m: string | null) => (m ? setError(m) : setError(null)),
  });

  // The reference shown/scored in edit mode: the edited notes, with the
  // octave slider applied for display. Save always operates on the canonical
  // (untransposed) notes — the display transform never leaks into the file.
  // Memoized like effRef above: pos updates every RAF frame, and
  // transposeRef re-maps every frame (24k f0 values) — recomputing it
  // on every render would dominate the playhead loop while editing.
  const activeRef = useMemo(
    () => (editing && editRef ? transposeRef(editRef, transpose) : effRef),
    [editing, editRef, transpose, effRef],
  );

  const refNote = activeRef ? noteAt(activeRef, pos) : null;

  // The lyrics list currently on screen: the editable copy in edit mode, the
  // loaded lyrics otherwise. The highlight + auto-scroll track this, so editing
  // a line's timing moves the highlight with it.
  const displayLyrics = useMemo<LyricLine[]>(
    () => (editing ? editableLyrics ?? [] : lyrics ?? []),
    [editing, editableLyrics, lyrics],
  );

  // Lyrics highlight (current line, amber-arrow index) + auto-scroll.
  const { currentLyricIdx, markedLyricIdx } = useLyricsHighlight(
    displayLyrics,
    pos,
    lyricsRef,
  );

  // Update the ref the playback engine scores/durations against (the getter
  // passed to usePlayback reads this; see the cycle note above).
  activeRefRef.current = activeRef;

  const loadRef = useCallback(
    (r: Reference) => {
      // Clear the playback state (stops the loop, resets pos/score/finished).
      resetForNewSong();
      setRef(r);
      // Exiting edit mode (clears the local note/lyric copies + history).
      stopEditing();
      setServerSong(null);
      setLyrics(null);
      setError(null);
      void loadTrackFor(null);
    },
    [resetForNewSong, stopEditing, loadTrackFor],
  );

  // --- Reference server: pull a shared song library over HTTP ---
  const handleServerUrl = useCallback((url: string) => {
    setServerUrl(url);
    try {
      localStorage.setItem('karaoke.serverUrl', url);
    } catch {
      /* ignore */
    }
  }, []);

  // The phone join URL persists too (karaoke.phoneBaseUrl), so editing it in
  // the QR card sticks across reloads.
  const handlePhoneUrl = useCallback((url: string) => {
    setPhoneBaseUrl(url);
    try {
      localStorage.setItem('karaoke.phoneBaseUrl', url);
    } catch {
      /* ignore */
    }
  }, []);

  // Octave and offset persist too (karaoke.octave / karaoke.offset), so they
  // stick across reloads. handleTranspose goes to useSession as onTranspose,
  // so an octave pushed from a phone remote persists as well as a local one.
  const handleTranspose = useCallback((n: number) => {
    setTranspose(n);
    try {
      localStorage.setItem('karaoke.octave', String(n));
    } catch {
      /* ignore */
    }
  }, []);
  const handleOffset = useCallback((n: number) => {
    setOffset(n);
    try {
      localStorage.setItem('karaoke.offset', String(n));
    } catch {
      /* ignore */
    }
  }, []);

  const loadSongs = useCallback(() => {
    if (!serverUrl) return;
    listSongs(serverUrl)
      .then((list) => {
        setSongs(list);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [serverUrl]);

  // YouTube -> reference extraction (same as the phone remote), tucked at the
  // bottom of the page so it's out of the way during a session. (Defined
  // after loadSongs, which it uses to refresh the list on job completion.)
  const { ytUrl, setYtUrl, ytJobs, submitYt } = useYouTubeJobs(
    serverUrl,
    loadSongs,
    setErrorStable,
  );

  const loadSong = useCallback(
    (id: string) => {
      getSong(serverUrl, id)
        .then((song) => {
          loadRef(song.reference);
          setServerSong(song);
          setLyrics(song.lyrics);
          setError(null);
          void loadTrackFor(song);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [serverUrl, loadRef, loadTrackFor],
  );

  // Like loadSong, but returns a promise (so a session can defer a play until
  // the song is loaded). Awaits the backing track so the caller can play it.
  const loadSongAsync = useCallback(
    (id: string) =>
      getSong(serverUrl, id).then(async (song) => {
        loadRef(song.reference);
        setServerSong(song);
        setLyrics(song.lyrics);
        setError(null);
        await loadTrackFor(song);
        return song;
      }),
    [serverUrl, loadRef, loadTrackFor],
  );

  // Push the currently-loaded (local) reference to the server as a new song.
  const handleCreateSong = useCallback(
    (title: string, artist: string) => {
      if (!ref || !serverUrl) return;
      createSong(serverUrl, { title, artist, reference: ref })
        .then((song) => {
          setServerSong(song);
          // POST is idempotent by title+artist: the returned song may already
          // be in the list, so replace it in place rather than appending.
          setSongs((list) =>
            list.some((s) => s.id === song.id)
              ? list.map((s) => (s.id === song.id ? song : s))
              : [...list, song],
          );
          setError(null);
          void loadTrackFor(song);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [ref, serverUrl, loadTrackFor],
  );

  // Remove the currently-loaded server song from the database.
  const handleDeleteSong = useCallback(() => {
    if (!serverSong || !serverUrl) return;
    if (!window.confirm(`Delete "${serverSong.title}" from the server?`)) {
      return;
    }
    deleteSong(serverUrl, serverSong.id)
      .then(() => {
        setSongs((list) => list.filter((s) => s.id !== serverSong.id));
        setServerSong(null);
        setError(null);
        void loadTrackFor(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [serverSong, serverUrl, loadTrackFor]);


  // --- Jackbox-style session: the server is the source of truth; the host
  // reconciles state into real playback, and controls send commands so phones
  // see the change. With no session, controls act locally (M1 mode).
  // State + reconciler live in useSession.
  const {
    sessionCode,
    sessionState,
    startSession,
    stopSession,
    doPlay,
    doStop,
    doRestart,
    doSkip,
    doQueue,
    doSetVolume,
    doSetOctave,
    doSetOffset,
    upNextTitle,
  } = useSession({
    serverUrl,
    songs,
    finished,
    onError: setErrorStable,
    loadSongAsync,
    play,
    stop,
    restart,
    posRef,
    volume,
    transpose,
    offset,
    onVolume: setVolume,
    onTranspose: handleTranspose,
    onOffset: handleOffset,
  });

  // Start a 3-second countdown, then play from song position `from`.

  return (
    <div className="app">
      {sessionCode && (
        <SessionQR
          code={sessionCode}
          phoneBaseUrl={phoneBaseUrl}
          onUrlChange={handlePhoneUrl}
        />
      )}
      <header>
        <h1>Karaoke — live pitch</h1>
        <p className="sub">
          Sing along: the teal line is the reference melody, orange is your
          voice.
        </p>
      </header>
      <Controls
        ref={activeRef}
        playing={playing}
        trackLoading={trackLoading}
        countdown={countdown}
        pos={pos}
        onPlay={doPlay}
        onStop={doStop}
        onRestart={doRestart}
        onSkip={doSkip}
        onCountdownPlay={() => startCountdown(pos)}
        onSeek={seek}
        showDiag={showDiag}
        onToggleDiag={setShowDiag}
        monitorVolume={monitorVolume}
        onMonitorVolume={setMonitorVolume}
        transpose={transpose}
        onTranspose={doSetOctave}
        error={error}
        offset={offset}
        onOffset={doSetOffset}
        volume={volume}
        onVolume={doSetVolume}
        serverUrl={serverUrl}
        onServerUrl={handleServerUrl}
        onLoadSongs={loadSongs}
        songs={songs}
        serverSongId={serverSong?.id ?? null}
        onLoadSong={loadSong}
        onQueueSong={doQueue}
        sessionCode={sessionCode}
        sessionQueue={sessionState?.queue ?? []}
        sessionCurrent={sessionState?.current ?? null}
        onStartSession={startSession}
        onStopSession={stopSession}
        onCreateSong={handleCreateSong}
        onDeleteSong={handleDeleteSong}
        serverSongHasTrack={serverSong?.has_track ?? false}
        editing={editing}
        onStartEditing={startEditing}
        onStopEditing={stopEditing}
      />
      <div className="strip-score-wrap">
        <PitchStrip
          ref={activeRef}
          points={pointsRef.current}
          now={pos}
          running={playing}
          countdown={countdown}
          editing={editing}
          selected={selected}
          lockAxis={lockAxis}
          onSelectionChange={handleSelectionChange}
          onNotesChange={handleNotesChange}
          onGestureEnd={handleGestureEnd}
        />
        {/* The final score floats over the notes; the live score stays in flow. */}
        {finished && <Score score={score} finished={finished} upNext={upNextTitle} />}
      </div>
      {/* Timestamped lyrics — editable in edit mode, read-only otherwise */}
      {editing ? (
        <LyricsEditor
          lines={editableLyrics ?? []}
          currentLyricIdx={currentLyricIdx}
          selectedLyrics={selectedLyrics}
          onSelectLyrics={setSelectedLyrics}
          lyricShift={lyricShift}
          onLyricShiftChange={setLyricShift}
          onShiftSelected={shiftSelectedLyrics}
          lyricFind={lyricFind}
          onLyricFindChange={setLyricFind}
          lyricReplace={lyricReplace}
          onLyricReplaceChange={setLyricReplace}
          onReplaceAll={replaceLyricText}
          onLineChange={updateLyricLine}
          onDeleteLine={deleteLyricLine}
          onAddLine={addLyricLine}
        />
      ) : (
        <LyricsPanel
          lines={displayLyrics}
          currentLyricIdx={currentLyricIdx}
          markedLyricIdx={markedLyricIdx}
          containerRef={lyricsRef}
        />
      )}
      {editing && (
        <EditBar
          hasSelection={selected.length > 0}
          lockAxis={lockAxis}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          onUndo={undo}
          onRedo={redo}
          onDelete={deleteNote}
          onAdd={addNote}
          onCopy={copyNotes}
          onPaste={pasteNotes}
          canCopy={selected.length > 0}
          canPaste={noteClipboard !== null && noteClipboard.length > 0}
          onSave={saveReference}
          onDone={stopEditing}
          dirty={isDirty}
          title={editTitle}
          artist={editArtist}
          onTitleChange={setEditTitle}
          onArtistChange={setEditArtist}
        />
      )}
      <Readout refNote={refNote} latest={latest} now={pos} />
      {!finished && <Score score={score} finished={finished} upNext={upNextTitle} />}
      {showDiag && <Diagnostics d={diag} />}
      <YouTubeAdd
        ytUrl={ytUrl}
        ytJobs={ytJobs}
        onUrlChange={setYtUrl}
        onSubmit={submitYt}
      />
    </div>
  );
}
