import json
import unittest

import httpx

from app.director.outline import ReviewClip, plan_director_outline, single_pass_allowed
from app.director.instructions import is_text_edit
from app.media.analysis import SourceCues
from app.providers.glm import DirectorContentFiltered


class DirectorOutlineProtocolTest(unittest.TestCase):
    def test_text_only_requires_a_complete_edit(self):
        for message in ("不要口播，也不要字幕", "请取消配音和字幕。", "文案再简短一点", "风格改得高级一点", "口播改成英文"):
            self.assertTrue(is_text_edit(message), message)
        for message in ("不要口播，看看第5秒的手势", "不要字幕？", "不要口播，配音改为中文", "文案再短点，换主图", "是否口播：不要口播"):
            self.assertFalse(is_text_edit(message), message)

    def test_single_pass_requires_uncontested_no_subtitles(self):
        self.assertTrue(single_pass_allowed(36_000, "happywan", "不要字幕。", "请不要字幕。"))
        for brief, rules in [
            ("不要字幕。", "保留中文字幕"),
            ("不要字幕。", "不要字幕，添加英文字幕"),
            ("不要字幕，翻译原字幕。", ""),
            ("不要口播。", "不要字幕。"),
            ("删除旧字幕。", ""),
        ]:
            with self.subTest(brief=brief, rules=rules):
                self.assertFalse(single_pass_allowed(36_000, "happywan", brief, rules))
        self.assertFalse(single_pass_allowed(36_001, "happywan", "不要字幕。", ""))
        self.assertFalse(single_pass_allowed(12_000, "wan3", "不要字幕。", ""))

    def test_selects_only_reviewed_candidates_and_retains_usage(self):
        result, calls = self.outline(12_000)
        self.assertEqual(result.strategy, "glm_reviewed_candidates")
        self.assertEqual(result.timeline.segments[0].end_ms, 12_000)
        self.assertEqual(result.cut_reasons, ("商品完成展示后切换。",))
        self.assertEqual(result.review_windows[0]["visible_subtitles"][0]["text"], "原片文字")
        self.assertEqual([row.request_id for row in result.usage], ["chat-window", "chat-outline"])
        self.assertEqual(calls, ["window", "outline"])

    def test_unobserved_cut_falls_back_to_the_local_partition(self):
        result, calls = self.outline(9_250)
        self.assertEqual(result.strategy, "local_fallback")
        self.assertEqual(result.timeline.segments[0].end_ms, 9_000)
        self.assertTrue(result.warnings)
        self.assertEqual(calls, ["window", "outline"])

    def test_content_filter_rejection_is_not_replaced_with_a_local_plan(self):
        def handle(_request):
            return httpx.Response(200, json={"choices": [{"finish_reason": "sensitive"}]})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            with self.assertRaises(DirectorContentFiltered):
                self.request_outline(client)

    def outline(self, time_ms):
        calls = []

        def handle(request):
            payload = json.loads(request.content)
            content = payload["messages"][1]["content"]
            packet = json.loads(content[-1]["text"].splitlines()[-2])
            self.assertEqual(payload["model"], "glm-5.3-flash")
            if "window" in packet:
                stage = "window"
                self.assertEqual(content[0], {
                    "type": "video_url", "video_url": {"url": "https://media.example/window.mp4"},
                })
                self.assertIn(12_000, packet["inspection_ticks_ms"])
                document = {
                    "readable": True,
                    "summary": "原片出现商品展示后切换。",
                    "scenes": [{"start_ms": 0, "end_ms": 20_000, "summary": "商品沿原机位转动。"}],
                    "prefer_ms": [9_000, 12_000],
                    "avoid_ms": [10_001],
                    "visible_subtitles": [{"start_ms": 1_000, "end_ms": 2_000, "text": "原片文字"}],
                }
            else:
                stage = "outline"
                self.assertNotIn("video_url", [block["type"] for block in content])
                self.assertIn(12_000, packet["candidate_cut_points_ms"])
                self.assertNotIn(10_001, packet["candidate_cut_points_ms"])
                document = {"cut_points": [{"time_ms": time_ms, "reason": "商品完成展示后切换。"}]}
            calls.append(stage)
            return httpx.Response(200, json={
                "id": "chat-" + stage,
                "choices": [{"finish_reason": "stop", "message": {"content": json.dumps(document)}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 4},
            })

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            return self.request_outline(client), calls

    @staticmethod
    def request_outline(client):
        return plan_director_outline(
            client, "test-key", duration_ms=20_000,
            evidence=SourceCues((10_001,), (), True), utterances=(),
            clips=(ReviewClip(0, 20_000, "https://media.example/window.mp4"),),
            product_image_urls=("https://media.example/product.jpg",),
            market="PH", language="en", brief="突出商品细节",
        )
