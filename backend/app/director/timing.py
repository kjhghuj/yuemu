"""仅记录内部编号、阶段和耗时，不记录用户输入或媒体地址。"""
import logging
from time import monotonic

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)


class DirectorTiming:
    def __init__(self, identifier):
        self.identifier = identifier
        self.start = self.last = monotonic()

    def mark(self, stage, **metrics):
        now = monotonic()
        logger.info("director id=%s stage=%s delta_ms=%.1f elapsed_ms=%.1f %s",
                    self.identifier, stage, (now - self.last) * 1000, (now - self.start) * 1000, metrics)
        self.last = now

    def usage(self, stage, tokens):
        usage = tokens or {}
        details = usage.get("completion_tokens_details")
        self.mark(stage, input_tokens=usage.get("prompt_tokens"), output_tokens=usage.get("completion_tokens"),
                  reasoning_tokens=details.get("reasoning_tokens") if isinstance(details, dict) else None)
