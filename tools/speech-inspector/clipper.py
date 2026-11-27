"""Keep recordings and named clips locally; cache batch speaker labels."""

import array
import hashlib
import http.client
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time
import uuid
from http import HTTPStatus
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from operation_logging import make_logger

LOGGER = make_logger("clipper")

ROOT = Path(__file__).resolve().parents[2]
AUDIO = ROOT / 'research' / 'audio'
STORE = ROOT / '.build' / 'clipper'
MODEL = 'universal-3-5-pro'
API_URL = 'https://api.assemblyai.com/v2/transcript'
API_HOST = 'api.assemblyai.com'
MAX_UPLOAD = 2 * 1024 ** 3
CHUNK_BYTES = 1024 * 1024
PEAK_COUNT = 1800
PEAK_SAMPLE_RATE = 8000
COMMAND_TIMEOUT = 600
API_TIMEOUT = 120
POLL_SECONDS = 3
MAX_JSON = 8192
# Encode each container to keep precise cuts and the source file format.
CLIP_ENCODERS = {
    '.wav': ('-c:a', 'pcm_s16le'),
    '.mp3': ('-c:a', 'libmp3lame', '-q:a', '2'),
    '.m4a': ('-c:a', 'aac', '-b:a', '192k'),
    '.aac': ('-c:a', 'aac', '-b:a', '192k'),
    '.flac': ('-c:a', 'flac'),
    '.ogg': ('-c:a', 'libopus', '-b:a', '128k', '-ar', '48000'),
    '.opus': ('-c:a', 'libopus', '-b:a', '128k', '-ar', '48000'),
    '.aiff': ('-c:a', 'pcm_s16be'),
    '.aif': ('-c:a', 'pcm_s16be'),
    '.webm': ('-c:a', 'libopus', '-b:a', '128k', '-ar', '48000'),
    '.mp4': ('-c:a', 'aac', '-b:a', '192k'),
}
EXTENSIONS = set(CLIP_ENCODERS)
LOCK = threading.RLock()
ACTIVE_SUBMISSIONS = set()


# Keep all paths inside fixed local directories, including existing recordings.
def directories():
    for path in (AUDIO, STORE):
        if path.is_symlink() or any(p.is_symlink() for p in path.parents):
            raise ValueError('Audio storage must not use symbolic links')
        path.mkdir(parents=True, exist_ok=True)


def audio_path(name):
    if not isinstance(name, str) or Path(name).name != name or name in {'', '.', '..'}:
        raise ValueError('Invalid file name')
    path = AUDIO / name
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError('Audio file not found')
    return path


def metadata_path(identifier):
    if not re.fullmatch(r'[0-9a-f]{32}', identifier):
        raise ValueError('Invalid recording ID')
    path = STORE / f'{identifier}.json'
    if path.is_symlink():
        raise ValueError('Invalid metadata path')
    return path


# Atomic snapshots preserve transcript IDs and clip offsets across restarts.
def save(data):
    target = metadata_path(data['id'])
    with tempfile.NamedTemporaryFile(mode='w', dir=STORE, delete=False) as output:
        temporary = Path(output.name)
        json.dump(data, output, allow_nan=False)
        output.flush()
        os.fsync(output.fileno())
    try:
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def load(identifier):
    data = json.loads(metadata_path(identifier).read_text())
    audio_path(data['filename'])
    return data


def probe(path):
    result = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration:stream=codec_type',
                             '-of', 'json', str(path)], capture_output=True, timeout=COMMAND_TIMEOUT, check=True)
    info = json.loads(result.stdout)
    if not any(stream.get('codec_type') == 'audio' for stream in info.get('streams', [])):
        raise ValueError('The file has no audio stream')
    duration = float(info['format']['duration'])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError('Cannot read audio duration')
    return duration


# Decode to disk and read fixed blocks so hour-long files do not fill memory.
def peaks(path, duration):
    with tempfile.TemporaryFile(dir=STORE) as pcm:
        subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-vn', '-ac', '1', '-ar',
                        str(PEAK_SAMPLE_RATE), '-f', 's16le', '-'], stdout=pcm,
                       stderr=subprocess.PIPE, timeout=COMMAND_TIMEOUT, check=True)
        pcm.seek(0)
        values = [0] * PEAK_COUNT
        sample_index = 0
        samples_per_peak = max(1, duration * PEAK_SAMPLE_RATE / PEAK_COUNT)
        while block := pcm.read(CHUNK_BYTES):
            samples = array.array('h', block)
            if os.sys.byteorder != 'little':
                samples.byteswap()
            for sample in samples:
                index = min(PEAK_COUNT - 1, int(sample_index / samples_per_peak))
                values[index] = max(values[index], abs(sample))
                sample_index += 1
        scale = max(max(values), 1)
        return [round(value / scale, 4) for value in values]


def discover():
    directories()
    known = {}
    for path in STORE.glob('*.json'):
        if path.is_symlink():
            continue
        try:
            data = load(path.stem)
            known[data['filename']] = data
        except (ValueError, KeyError, FileNotFoundError):
            continue
    clip_files = {clip['filename'] for item in known.values() for clip in item.get('clips', [])}
    for path in AUDIO.iterdir():
        if path.is_symlink() or not path.is_file() or path.suffix.lower() not in EXTENSIONS or path.name in known or path.name in clip_files:
            continue
        identifier = hashlib.sha256(path.name.encode()).hexdigest()[:32]
        data = {'id': identifier, 'name': path.name, 'filename': path.name, 'status': 'unprocessed',
                'duration': None, 'peaks': [], 'utterances': [], 'model': MODEL, 'error': None}
        save(data)
        known[path.name] = data
    return sorted(known.values(), key=lambda item: item['name'].lower())


def public(data):
    result = {key: data.get(key) for key in ('id', 'name', 'duration', 'status', 'error', 'model', 'peaks', 'utterances')}
    result['format'] = Path(data['filename']).suffix.lower().lstrip('.')
    result['retry_allowed'] = bool(data.get('retry_allowed'))
    result['audio_url'] = f"/clipper/api/recordings/{data['id']}/audio"
    result['clips'] = data.get('clips', [])
    return result


def request_json(url, key, body=None):
    request = Request(url, data=None if body is None else json.dumps(body).encode(),
                      headers={'Authorization': key, 'Content-Type': 'application/json'})
    with urlopen(request, timeout=API_TIMEOUT) as response:
        return json.load(response)


# Submission runs once in the background; GET requests only poll the saved job.
def submit(identifier, key):
    phase = 'upload'
    try:
        data = load(identifier)
        source = audio_path(data['filename'])
        connection = http.client.HTTPSConnection(API_HOST, timeout=API_TIMEOUT)
        try:
            connection.putrequest('POST', '/v2/upload')
            connection.putheader('Authorization', key)
            connection.putheader('Content-Type', 'application/octet-stream')
            connection.putheader('Content-Length', str(source.stat().st_size))
            connection.endheaders()
            with source.open('rb') as audio:
                while block := audio.read(CHUNK_BYTES):
                    connection.send(block)
            response = connection.getresponse()
            if response.status != HTTPStatus.OK:
                raise ValueError(f'AssemblyAI upload failed (HTTP {response.status})')
            upload_url = json.load(response)['upload_url']
        finally:
            connection.close()
        phase = 'submit'
        transcript = request_json(API_URL, key, {'audio_url': upload_url,
                                  'speech_models': [MODEL], 'speaker_labels': True, 'disfluencies': True})
        with LOCK:
            data = load(identifier)
            data.update(transcript_id=transcript['id'], status=transcript['status'], error=None)
            save(data)
    except Exception as error:
        with LOCK:
            data = load(identifier)
            retry = phase == 'upload' or isinstance(error, HTTPError) and error.code < HTTPStatus.INTERNAL_SERVER_ERROR
            data.update(status='error', retry_allowed=retry, error=('Cannot submit audio to AssemblyAI. Try again.' if retry else
                        'Submission result is unknown. Check AssemblyAI before submitting again.'))
            LOGGER.error('operation=clipper_submit status=failed phase=%s error_type=%s', phase, type(error).__name__)
            save(data)
    finally:
        with LOCK:
            ACTIVE_SUBMISSIONS.discard(identifier)


def refresh(data, key):
    if data['status'] not in {'queued', 'processing'} or not data.get('transcript_id') or not key:
        return data
    if time.time() - data.get('last_poll', 0) < POLL_SECONDS:
        return data
    transcript = request_json(f"{API_URL}/{data['transcript_id']}", key)
    data.update(status=transcript['status'], error=transcript.get('error'), last_poll=time.time(),
                retry_allowed=transcript['status'] == 'error')
    if transcript.get('speech_model_used'):
        data['model'] = transcript['speech_model_used']
    if data['status'] == 'completed':
        data['utterances'] = transcript.get('utterances') or []
    save(data)
    return data


def detail(identifier, key):
    data = load(identifier)
    if data['status'] == 'queued' and not data.get('transcript_id') and identifier not in ACTIVE_SUBMISSIONS:
        data.update(status='error', error='Server stopped before the job ID was saved. Check AssemblyAI before submitting again.')
        save(data)
    if data['duration'] is None:
        data['duration'] = probe(audio_path(data['filename']))
        save(data)
    if not data['peaks']:
        data['peaks'] = peaks(audio_path(data['filename']), data['duration'])
        save(data)
    return public(refresh(data, key))


# Stream byte ranges so the browser can seek without loading the whole recording.
def stream(handler, path):
    size = path.stat().st_size
    start, end = 0, size - 1
    code = HTTPStatus.OK
    requested = handler.headers.get('Range')
    if requested:
        match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
        if not match or not any(match.groups()):
            handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            handler.send_header('Content-Range', f'bytes */{size}')
            handler.send_header('Content-Length', '0')
            handler.end_headers()
            return
        first, last = match.groups()
        if first:
            start = int(first)
            end = min(int(last), end) if last else end
        else:
            start = max(0, size - int(last))
        if start > end or start >= size:
            handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            handler.send_header('Content-Range', f'bytes */{size}')
            handler.send_header('Content-Length', '0')
            handler.end_headers()
            return
        code = HTTPStatus.PARTIAL_CONTENT
    handler.send_response(code)
    handler.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
    handler.send_header('Accept-Ranges', 'bytes')
    handler.send_header('Content-Length', str(end - start + 1))
    if code == HTTPStatus.PARTIAL_CONTENT:
        handler.send_header('Content-Range', f'bytes {start}-{end}/{size}')
    handler.end_headers()
    with path.open('rb') as source:
        source.seek(start)
        remaining = end - start + 1
        while remaining:
            block = source.read(min(CHUNK_BYTES, remaining))
            if not block:
                break
            handler.wfile.write(block)
            remaining -= len(block)


def name(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 160 or Path(value).name != value or any(ord(c) < 32 for c in value):
        raise ValueError('Use a file name without folders, with at most 160 characters')
    return value.strip()


def upload(handler, query):
    filename = name(parse_qs(query).get('name', [''])[0])
    if Path(filename).suffix.lower() not in EXTENSIONS:
        raise ValueError('Choose a WAV, MP3, or other supported audio file')
    length = int(handler.headers.get('Content-Length', '0'))
    if not 0 < length <= MAX_UPLOAD:
        raise ValueError('Upload must be between 1 byte and 2 GiB')
    destination = AUDIO / filename
    if destination.exists() or destination.is_symlink():
        raise ValueError('A file with this name already exists')
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=AUDIO, suffix=Path(filename).suffix, delete=False) as output:
            temporary = Path(output.name)
            remaining = length
            while remaining:
                block = handler.rfile.read(min(CHUNK_BYTES, remaining))
                if not block:
                    raise ValueError('Upload ended before all bytes arrived')
                output.write(block)
                remaining -= len(block)
        duration = probe(temporary)
        os.link(temporary, destination)
        identifier = hashlib.sha256(filename.encode()).hexdigest()[:32]
        data = {'id': identifier, 'name': filename, 'filename': filename, 'status': 'unprocessed',
                'duration': duration, 'peaks': [], 'utterances': [], 'model': MODEL, 'error': None}
        data['peaks'] = peaks(destination, duration)
        save(data)
        return public(data)
    except Exception:
        if temporary and destination.exists() and destination.stat().st_ino == temporary.stat().st_ino:
            destination.unlink()
        raise
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


def create_clip(identifier, payload):
    data = load(identifier)
    clip_name = name(payload.get('name'))
    extension = Path(data['filename']).suffix.lower()
    # Replace an audio suffix; retain custom text such as "meeting.v2".
    if Path(clip_name).suffix.lower() in EXTENSIONS:
        clip_name = str(Path(clip_name).with_suffix(''))
    filename = name(clip_name + extension)
    start, end = payload.get('start'), payload.get('end')
    if type(start) not in {int, float} or type(end) not in {int, float} or not math.isfinite(start) or not math.isfinite(end):
        raise ValueError('Start and end must be finite seconds')
    duration = data['duration'] or probe(audio_path(data['filename']))
    if not 0 <= start < end <= duration:
        raise ValueError('Select start and end times inside the recording')
    destination = AUDIO / filename
    if destination.exists() or destination.is_symlink():
        raise ValueError('A file with this name already exists')
    with tempfile.NamedTemporaryFile(dir=AUDIO, suffix=extension, delete=False) as output:
        temporary = Path(output.name)
    try:
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(start), '-i', str(audio_path(data['filename'])),
                        '-t', str(end - start), '-vn', *CLIP_ENCODERS[extension], str(temporary)],
                       capture_output=True, timeout=COMMAND_TIMEOUT, check=True)
        os.link(temporary, destination)
        clip = {'id': uuid.uuid4().hex, 'name': filename, 'filename': filename, 'start': start,
                'end': end, 'duration': end - start, 'recording_id': identifier}
        clip['audio_url'] = f"/clipper/api/clips/{clip['id']}/audio"
        data.setdefault('clips', []).append(clip)
        save(data)
        return clip
    except Exception:
        if destination.exists() and destination.stat().st_ino == temporary.stat().st_ino:
            destination.unlink()
        raise
    finally:
        temporary.unlink(missing_ok=True)


# Keep API failures readable and local; never return keys or upstream request bodies.
def handle(handler, key):
    parsed = urlparse(handler.path)
    if not parsed.path.startswith('/clipper/api/'):
        return False
    try:
        parts = parsed.path.removeprefix('/clipper/api/').strip('/').split('/')
        if handler.command == 'GET' and len(parts) == 3 and parts[2] == 'audio':
            with LOCK:
                directories()
                if parts[0] == 'recordings':
                    source = audio_path(load(parts[1])['filename'])
                elif parts[0] == 'clips':
                    clip = next((clip for item in discover() for clip in item.get('clips', []) if clip['id'] == parts[1]), None)
                    if clip is None:
                        raise FileNotFoundError()
                    source = audio_path(clip['filename'])
                else:
                    raise FileNotFoundError()
            stream(handler, source)
            return True
        with LOCK:
            directories()
            parts = parsed.path.removeprefix('/clipper/api/').strip('/').split('/')
            method = handler.command
            if parts == ['recordings']:
                if method == 'GET':
                    body = {'recordings': [{key: value for key, value in public(item).items()
                                           if key not in {'peaks', 'utterances', 'clips'}} for item in discover()]}
                elif method == 'POST':
                    body = upload(handler, parsed.query)
                else:
                    raise FileNotFoundError()
            elif parts == ['clips'] and method == 'GET':
                body = {'clips': [clip for item in discover() for clip in item.get('clips', [])]}
            elif len(parts) in {2, 3} and parts[0] == 'recordings':
                identifier = parts[1]
                data = load(identifier)
                if len(parts) == 2 and method == 'GET':
                    body = detail(identifier, key)
                elif len(parts) == 3 and parts[2] == 'transcribe' and method == 'POST':
                    if not key:
                        raise ValueError('Set ASSEMBLYAI_API_KEY in .env or the environment')
                    if data['status'] == 'error' and not data.get('retry_allowed'):
                        raise ValueError(data.get('error') or 'Check AssemblyAI before submitting again')
                    if data['status'] == 'unprocessed' or data.get('retry_allowed'):
                        data.pop('transcript_id', None)
                        data['retry_allowed'] = False
                        data.update(status='queued', error=None)
                        save(data)
                        ACTIVE_SUBMISSIONS.add(identifier)
                        threading.Thread(target=submit, args=(identifier, key), daemon=True).start()
                    body = public(data)
                elif len(parts) == 3 and parts[2] == 'clips' and method == 'POST':
                    length = int(handler.headers.get('Content-Length', '0'))
                    if not 0 < length <= MAX_JSON:
                        raise ValueError('Invalid clip request size')
                    payload = json.loads(handler.rfile.read(length))
                    if not isinstance(payload, dict):
                        raise ValueError('Invalid clip request')
                    body = create_clip(identifier, payload)
                else:
                    raise FileNotFoundError()
            else:
                raise FileNotFoundError()
        handler.reply(HTTPStatus.OK, body)
    except FileNotFoundError:
        handler.reply(HTTPStatus.NOT_FOUND, {'error': 'Recording, clip, or audio tool not found'})
    except (ValueError, TypeError, KeyError) as error:
        handler.reply(HTTPStatus.BAD_REQUEST, {'error': str(error) or 'Invalid request'})
    except subprocess.CalledProcessError:
        handler.reply(HTTPStatus.BAD_REQUEST, {'error': 'Cannot decode this audio file'})
    except (OSError, subprocess.TimeoutExpired):
        handler.reply(HTTPStatus.BAD_GATEWAY, {'error': 'Cannot process audio or contact AssemblyAI'})
    return True
