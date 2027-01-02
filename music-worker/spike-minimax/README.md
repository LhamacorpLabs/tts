# MiniMax-Music3 test

Tries [MiniMax-Music3](https://huggingface.co/MiniMaxAI/MiniMax-Music3) on a 12 GB card before the music worker is
changed to use it. It is not part of the app.

Needs an NVIDIA card with 12 GB, about 30 GB of free system RAM for `full` mode, and about 40 GB of disk. Close other
programs that use the GPU.

    ./run.sh                          # a metal instrumental and a song with vocals, 30 s each, 4-bit language model
    ./run.sh --mode full --songs metal   # the same seed without compression: much slower
    ./run.sh --style "..." --lyrics "[verse]\nFirst line\nSecond line" --seconds 60 --seed 3

Songs and `report-<mode>.json` are written to `data/out/`.

The license lets anyone use it, but a commercial product must show "MiniMax-Music3" in its interface, and needs
MiniMax's permission above 20 million USD of yearly revenue.
