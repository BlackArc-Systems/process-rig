# Runner image for ProcessRig behaviors (runner name: behaviors-python).
# Standard library only. Behaviors run offline as user 65534 with a read-only root.
# Build: docker build -t processrig-behaviors-python:0.1.0 behaviors/_images/python
# Approve on the host: add the tag to BSF_RUNNER_IMAGES and map it in
# BSF_BEHAVIOR_RUNNERS='{"behaviors-python":"processrig-behaviors-python:0.1.0"}'.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONHASHSEED=0 \
    TZ=UTC \
    LC_ALL=C.UTF-8
RUN python3 -c "import json, decimal, csv" && rm -rf /root/.cache
USER 65534:65534
WORKDIR /work
