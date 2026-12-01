"""Generate audio-only, matched variants from the original Upcountry take."""

import argparse
from pathlib import Path
import subprocess

import numpy as np


RATE = 16000
FILTER = "highpass=f=300,highpass=f=300,lowpass=f=3400,lowpass=f=3400"


def generate(ffmpeg, source, assets):
    def convert(*args, audio=None):
        return subprocess.run([ffmpeg, "-nostdin", "-v", "error", *args],
                              input=audio, stdout=subprocess.PIPE, check=True).stdout

    def decode(filename):
        return np.frombuffer(convert("-i", str(filename), "-vn", "-ac", "1", "-ar", str(RATE),
                                     "-f", "f32le", "pipe:1"), dtype="<f4")

    def write(samples, path, telephone=False):
        raw = ("-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "pipe:0")
        if telephone:
            encoded = convert(*raw, "-af", FILTER, "-ar", "8000", "-c:a", "pcm_alaw",
                              "-f", "alaw", "pipe:1", audio=samples.tobytes())
            convert("-f", "alaw", "-ar", "8000", "-ac", "1", "-i", "pipe:0", "-map_metadata", "-1",
                    "-c:a", "pcm_s16le", "-n", str(path), audio=encoded)
        else:
            convert(*raw, "-map_metadata", "-1", "-c:a", "pcm_s16le", "-n", str(path), audio=samples.tobytes())

    speech = decode(source)
    frame_size = RATE // 50
    frames = speech[: len(speech) // frame_size * frame_size].reshape(-1, frame_size)
    levels = np.sqrt(np.mean(frames ** 2, axis=1))
    active = np.repeat(levels >= max(levels.max() * 0.08, 0.001), frame_size)
    active = np.pad(active, (0, len(speech) - len(active)))
    speech_rms = np.sqrt(np.mean(speech[active] ** 2))
    assert np.isfinite(speech_rms) and speech_rms > 0, "No active speech found"
    base = decode(assets / "pause-clean.wav")
    write(speech, assets / "upcountry-clean.wav")
    write(speech, assets / "upcountry-phone-clean.wav", telephone=True)
    for kind in ("fan", "office"):
        mixed = decode(assets / f"pause-{kind}_noise_10db.wav")
        size = min(len(base), len(mixed))
        background = mixed[:size] - base[:size]
        fade_size = RATE // 4
        fade = np.linspace(0, 1, fade_size, dtype=np.float32)
        noise = background.copy()
        while len(noise) < len(speech):
            blend = noise[-fade_size:] * (1 - fade) + background[:fade_size] * fade
            noise = np.concatenate((noise[:-fade_size], blend, background[fade_size:]))
        noise = noise[:len(speech)]
        noise_rms = np.sqrt(np.mean(noise[active] ** 2))
        assert np.isfinite(noise_rms) and noise_rms > 0, f"No {kind} background found"
        combined = speech + noise * (speech_rms / (noise_rms * 10 ** (18 / 20)))
        combined = combined / max(1.0, float(np.max(np.abs(combined))) / 0.98)
        write(combined.astype("<f4"), assets / f"upcountry-phone-{kind}.wav", telephone=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ffmpeg")
    parser.add_argument("source", type=Path)
    parser.add_argument("assets", type=Path)
    args = parser.parse_args()
    generate(args.ffmpeg, args.source, args.assets)
