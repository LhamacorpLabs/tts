"""ACE-Step's dependencies from its pyproject.toml, without the ones this image installs or does not use:
PyTorch (installed first, from the CUDA 12.6 index) and nano-vllm (vLLM does not run on Pascal cards)."""
import sys
import tomllib

SKIP = ("torch==", "torch>=", "torchvision", "torchaudio", "nano-vllm")

with open(sys.argv[1], "rb") as file:
    for line in tomllib.load(file)["project"]["dependencies"]:
        if not line.startswith(SKIP):
            print(line)
