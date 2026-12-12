import json
import unittest

import httpx

from app.director.drafts import DirectorSettings, DraftNeedsReview, build_wan_prompt, draft_wan_segment
from app.director.outline import DirectorOutline
from app.editing.timeline import Segment, TimelinePlan
from app.providers.glm import DirectorResponseError


class WanDraftProtocolTest(unittest.TestCase):
    def test_checks_shots_preserves_operator_subtitle_and_repairs_required_speech(self):
        calls = []
        row = self.draft_row()
        row["subtitle"] = {"mode": "replace", "style": "底部白字", "cues": []}

        def handle(request):
            payload = json.loads(request.content)
            content = payload["messages"][1]["content"]
            self.assertEqual(content[0]["video_url"]["url"], "https://fixture.example/clip.mp4")
            packet = json.loads(content[-1]["text"].splitlines()[-2])
            self.assertTrue(packet["voice_required"])
            self.assertEqual(packet["segment"]["target_seconds"], 10)
            calls.append(packet["approved_subtitles"])
            if len(calls) == 1:
                return self.reply({"segments": [row]}, "draft-001")
            return self.reply({
                "voiceover": "Keep the label in view.",
                "voice_window": {"start_ms": 500, "end_ms": 3500},
                "voice_style": "清晰平稳",
                "facts_used": [],
            }, "voice-001")

        settings = self.settings("添加新口播并替换英文字幕。\n【字幕】\n1秒–2秒：Keep it in view")
        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            draft = self.request(client, settings)

        self.assertEqual(draft.voiceover, "Keep the label in view.")
        self.assertEqual(draft.edit_spec["subtitle"]["cues"], [
            {"start_ms": 1000, "end_ms": 2000, "text": "Keep it in view"},
        ])
        self.assertEqual([usage.request_id for usage in draft.usage], ["draft-001", "voice-001"])
        self.assertEqual(len(calls), 2)
        prompt = build_wan_prompt(draft, settings)
        self.assertIn("取整余量 9.999s–10.000s", prompt)
        self.assertIn('只逐字朗读："Keep the label in view."', prompt)

    def test_unobserved_subtitle_and_unsupported_claim_block_render_prompt(self):
        row = self.draft_row()
        row["visual_prompt"] = "商品售价 ¥199，使用原镜头突出新包装。"
        row["subtitle"] = {"mode": "replace", "style": "底部白字", "cues": [
            {"start_ms": 900, "end_ms": 1600, "text": "New caption"},
        ]}
        settings = self.settings("重点展示包装。")
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            draft = self.request(client, settings)

        self.assertTrue(draft.edit_spec["subtitle"]["pending"])
        self.assertTrue(draft.edit_spec["draft_pending"])
        with self.assertRaises(DraftNeedsReview):
            build_wan_prompt(draft, settings)

    def test_rejects_incomplete_shots_and_echoed_provider_token(self):
        row = self.draft_row()
        row["shots"][0]["end_ms"] = 5_000
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            with self.assertRaises(DraftNeedsReview):
                self.request(client, self.settings())

        row["visual_prompt"] = "test-key"
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            with self.assertRaises(DirectorResponseError):
                self.request(client, self.settings())

    @staticmethod
    def draft_row():
        return {
            "ordinal": 1, "role": "展示包装",
            "shots": [{"start_ms": 0, "end_ms": 9_999, "direction": "保持原机位，手部转动展示商品。"}],
            "visual_prompt": "以商品主图替换包装，保留原动作和接触阴影。",
            "product_lock": "保持图1的浅色包装和深色标签。",
            "subtitle": {"mode": "none", "style": "", "cues": []},
            "voiceover": "", "voice_window": None, "facts_used": [],
        }

    @staticmethod
    def reply(body, identifier="draft-001"):
        return httpx.Response(200, json={
            "id": identifier, "choices": [
                {"finish_reason": "stop", "message": {"content": json.dumps(body, ensure_ascii=False)}},
            ],
            "usage": {"prompt_tokens": 20, "completion_tokens": 8},
        })

    @staticmethod
    def settings(brief=""):
        return DirectorSettings("PH", "en", "720p", "9:16", brief)

    @staticmethod
    def request(client, settings):
        outline = DirectorOutline(TimelinePlan((Segment(0, 9_999),)), (), (), (), (), "local_fallback")
        return draft_wan_segment(
            client, "test-key", outline=outline, ordinal=1, settings=settings,
            silent_clip_url="https://fixture.example/clip.mp4", product_image_urls=("https://fixture.example/p.jpg",),
        )
