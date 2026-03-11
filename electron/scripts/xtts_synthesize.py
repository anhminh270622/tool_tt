import argparse
import os
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description="Synthesize speech with XTTS v2.")
    parser.add_argument("--text-file", required=True, help="Path to UTF-8 text file.")
    parser.add_argument("--speaker-wav", required=True, help="Path to speaker reference audio.")
    parser.add_argument("--output-wav", required=True, help="Output wav file path.")
    parser.add_argument("--language", default="vi", help="Language code, default vi.")
    args = parser.parse_args()

    if not os.path.exists(args.text_file):
        print("XTTS_ERROR: text file not found", file=sys.stderr)
        return 2
    if not os.path.exists(args.speaker_wav):
        print("XTTS_ERROR: speaker audio not found", file=sys.stderr)
        return 2

    with open(args.text_file, "r", encoding="utf-8") as f:
        text = f.read().strip()
    if not text:
        print("XTTS_ERROR: empty text", file=sys.stderr)
        return 2

    try:
        import torch
        from TTS.api import TTS
    except Exception as exc:
        print(
            "XTTS_ERROR: missing python dependencies. Install with: "
            "pip install TTS torch",
            file=sys.stderr,
        )
        print(str(exc), file=sys.stderr)
        return 3

    os.makedirs(os.path.dirname(args.output_wav), exist_ok=True)
    device = "cuda" if torch.cuda.is_available() else "cpu"

    try:
        tts = TTS(model_name="tts_models/multilingual/multi-dataset/xtts_v2").to(device)
        tts.tts_to_file(
            text=text,
            file_path=args.output_wav,
            speaker_wav=args.speaker_wav,
            language=args.language,
        )
    except Exception as exc:
        print("XTTS_ERROR: synthesis failed", file=sys.stderr)
        print(str(exc), file=sys.stderr)
        return 4

    print("XTTS_OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
