import json
import unittest

import httpx

from app.director.drafts import DirectorSettings, DraftNeedsReview, build_wan_prompt, draft_wan_segment
from app.director.instructions import default_bgm, preserve_voice_request, source_audio_request
from app.director.outline import DirectorOutline
from app.editing.timeline import Segment, TimelinePlan
from app.providers.glm import DirectorResponseError


class WanDraftProtocolTest(unittest.TestCase):
    def test_chat_brief_preserves_silence_across_rewrites(self):
        self.assertIn("不生成口播", preserve_voice_request("简化文案。", "取消口播及配音", ""))
        quiet = "不生成口播，不配音，不加音效。"
        self.assertEqual(preserve_voice_request(quiet, "不开口播", ""), quiet)
        rewritten = "保持静音，不生成口播，不出现任何旁白。"
        brief = preserve_voice_request(rewritten, "不开口播，不要配音，不要字幕。", "")
        followup = preserve_voice_request("仅把瓶身改为蓝色。", "改成蓝色", brief)
        self.assertEqual(preserve_voice_request(brief, "保持不变", brief), brief)
        spoken = "改为英文口播。"
        self.assertEqual(preserve_voice_request(spoken, spoken, followup), spoken)
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [self.draft_row()]}))) as client:
            for text in (quiet, brief, followup):
                draft = self.request(client, self.settings(text))
                self.assertFalse(draft.edit_spec["voice_required"])
                self.assertFalse(draft.voiceover)

    def test_voice_request_follows_last_instruction(self):
        row = {**self.draft_row(), "voiceover": "Look at the label."}
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            quiet = self.request(client, self.settings("声音层不开口播，保留音乐。"))
            spoken = self.request(client, self.settings("之前不开口播，改为需要英文口播。"))
        self.assertFalse(quiet.edit_spec["voice_required"])
        self.assertFalse(quiet.voiceover)
        self.assertTrue(spoken.edit_spec["voice_required"])
        self.assertEqual(spoken.voiceover, row["voiceover"])

    def test_user_brief_overrides_voice_preset_and_default_language(self):
        row = {**self.draft_row(), "voiceover": "Look at the label.", "audio_direction": "添加马来语旁白。"}
        calls = []

        def handle(request):
            instruction = json.loads(request.content)["messages"][1]["content"][-1]["text"]
            calls.append(json.loads(instruction.splitlines()[-2]))
            return self.reply({"segments": [row]})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            quiet = DirectorSettings("MY", "ms", "720p", "9:16", "不要口播", instruction="添加马来语旁白")
            prompt = build_wan_prompt(self.request(client, quiet), quiet)
            self.assertTrue(calls[-1]["voice_suppressed"])
            self.assertIn("不生成口播", prompt)
            self.assertNotIn("马来语旁白", prompt)
            self.assertNotIn(row["voiceover"], prompt)
            brief = preserve_voice_request("展示包装。", "口播改成英语", "不生成口播。")
            brief = preserve_voice_request("换成蓝色。", "换成蓝色", brief)
            spoken = DirectorSettings("MY", "ms", "720p", "9:16", brief, instruction="不要口播", video_mode="happywan")
            prompt = build_wan_prompt(self.request(client, spoken), spoken)
            self.assertTrue(calls[-1]["voice_required"])
            self.assertEqual(calls[-1]["project"]["language"], "en")
            self.assertIn("使用英语画外音", prompt)
            self.assertNotIn("马来语", prompt)
            self.assertEqual(len(calls), 2)

    def test_happywan_negative_voice_list_needs_no_voice_repair(self):
        settings = DirectorSettings("PH", "en", "720p", "9:16",
                                    "声音层不开启任何口播（用户明确否定口播）。不启用口播或 AI 配音，保留原片音轨与BGM。",
                                    video_mode="happywan")

        def handle(request):
            instruction = json.loads(request.content)["messages"][1]["content"][-1]["text"]
            packet = json.loads(instruction.splitlines()[-2])
            self.assertFalse(packet["voice_required"])
            self.assertTrue(packet["voice_suppressed"])
            self.assertTrue(packet["keep_source_audio"])
            return self.reply({"segments": [{**self.draft_row(), "voiceover": "Unwanted voice.",
                                              "audio_direction": "删除原片背景音，生成新音乐。"}]})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            draft = self.request(client, settings)
        self.assertEqual(len(draft.usage), 1)
        self.assertFalse(draft.voiceover)
        self.assertIsNone(draft.edit_spec["voice_window"])
        prompt = build_wan_prompt(draft, settings)
        self.assertIn("不生成口播", prompt)
        self.assertIn("保留原片背景音", prompt)
        self.assertNotIn("删除原片背景音", prompt)
        self.assertNotIn("生成新音乐", prompt)

    def test_video_model_uses_reference_bgm_without_mixing_the_original_voice(self):
        def handle(request):
            instruction = json.loads(request.content)["messages"][1]["content"][-1]["text"]
            packet = json.loads(instruction.splitlines()[-2])
            self.assertTrue(packet["reference_has_audio"])
            self.assertFalse(packet["keep_source_audio"])
            row = {**self.draft_row(), "audio_direction": "删除原声，改用轻快配乐。保留开盒音效。"}
            return self.reply({"segments": [row]})

        brief = preserve_voice_request("保留开盒音效，保留原片音轨与 BGM，不要口播。", "保留开盒音效，不要口播", "")
        self.assertEqual(brief, "保留开盒音效，不要口播。")
        self.assertEqual(preserve_voice_request("瓶盖改蓝并保留 BGM。不要口播。", "瓶盖改蓝", brief), "瓶盖改蓝。不要口播。")
        self.assertTrue(default_bgm(brief))
        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            for mode in ("happywan", "wan3"):
                settings = DirectorSettings("PH", "en", "720p", "9:16", brief, video_mode=mode)
                draft = self.request(client, settings, reference_has_audio=True)
                prompt = build_wan_prompt(draft, settings)
                self.assertFalse(draft.edit_spec["keep_source_audio"])
                self.assertIsNone(source_audio_request(prompt))
                self.assertIn("已有的背景音乐（BGM）", prompt)
                self.assertIn("保留开盒音效", prompt)
                self.assertIn("不生成口播", prompt)
                self.assertNotIn("无声底片", prompt)
                self.assertNotIn("轻快配乐", prompt)

    def test_bgm_default_yields_to_user_direction_and_missing_audio(self):
        changed = preserve_voice_request("仅替换商品。", "不要 BGM", "保留 BGM")
        followup = preserve_voice_request("瓶盖改为蓝色。", "换成蓝色", changed)
        self.assertFalse(default_bgm(followup))
        self.assertIn("不要 BGM", followup)
        row = self.draft_row()
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            silent = self.settings("仅替换商品")
            self.assertIn("没有音轨", build_wan_prompt(self.request(client, silent), silent))
            for brief in ("保留 BGM", "保留原片背景音乐", "保留原片完整音轨", "其他不要改变，保留视频原声。", "保留视频的原声"):
                self.assertFalse(default_bgm(brief))
                self.assertTrue(self.request(client, self.settings(brief)).edit_spec["keep_source_audio"])
            for brief in ("全片静音", "不要 BGM", "不保留视频原声", "配乐改成轻快的钢琴曲"):
                self.assertFalse(default_bgm(brief))
                row["audio_direction"] = brief
                settings = DirectorSettings("PH", "en", "720p", "9:16", brief, video_mode="happywan")
                draft = self.request(client, settings)
                self.assertFalse(draft.edit_spec["keep_source_audio"])
                self.assertEqual(draft.edit_spec["audio_direction"], brief)
                self.assertNotIn("已有声音", build_wan_prompt(draft, settings))

    def test_background_audio_and_voice_follow_separate_user_edits(self):
        brief = preserve_voice_request("删除原片背景音。", "不要有口播，保留原片中的背景音乐。", "")
        self.assertNotIn("删除原片背景音", brief)
        row = {**self.draft_row(), "voiceover": "Look at the label."}
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            quiet = self.request(client, self.settings(brief))
            self.assertTrue(quiet.edit_spec["keep_source_audio"])
            self.assertFalse(quiet.voiceover)
            brief = preserve_voice_request("改用英语口播。", "改用英语口播。", brief)
            spoken = DirectorSettings("MY", "ms", "720p", "9:16", brief, instruction="删除背景音，不要口播。")
            draft = self.request(client, spoken)
            self.assertTrue(draft.edit_spec["keep_source_audio"])
            self.assertIn("使用英语画外音", build_wan_prompt(draft, spoken))
            changed = preserve_voice_request(brief, "改为不保留原片背景音", brief)
            self.assertFalse(self.request(client, self.settings(changed)).edit_spec["keep_source_audio"])

    def test_voice_repair_uses_explicit_language_independently_of_captions(self):
        row = {**self.draft_row(), "voiceover": "看这里。", "subtitle": {
            "mode": "replace", "style": "下方居中", "cues": [{"start_ms": 300, "end_ms": 3000, "text": "Tali ungu."}],
        }}
        calls = []

        def handle(request):
            instruction = json.loads(request.content)["messages"][1]["content"][-1]["text"]
            project = json.loads(instruction.splitlines()[-2])["project"]
            self.assertEqual((project["language"], project["subtitle_language"]), ("en", "ms"))
            calls.append(instruction)
            return self.reply({"segments": [row]} if len(calls) == 1 else {"voiceover": "Purple strap."})

        settings = DirectorSettings("MY", "zh", "720p", "9:16", "生成马来语字幕，英语口播。", instruction="不要字幕。")
        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            prompt = build_wan_prompt(self.request(client, settings), settings)
        self.assertIn("英语口播", calls[1])
        self.assertIn('只逐字朗读："Purple strap."', prompt)
        self.assertIn('"Tali ungu."', prompt)

    def test_invalid_narration_can_use_requested_checked_captions_without_another_call(self):
        row = self.draft_row()
        row.update(voiceover="Free shipping.", voice_style="温柔女声",
                   subtitle={"mode": "replace", "style": "底部白字"})
        settings = self.settings("添加英文口播，逐句朗读新字幕。\n【字幕】\n1秒–3秒：Silver ring.\n4秒–6秒：Burgundy beads.")
        calls = []

        def handle(request):
            calls.append(request)
            return self.reply({"segments": [row]})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            draft = self.request(client, settings)
        self.assertEqual(len(calls), 1)
        self.assertEqual(draft.voiceover, "Silver ring. Burgundy beads.")
        self.assertEqual(draft.edit_spec["voice_window"], {"start_ms": 1000, "end_ms": 6000})
        self.assertIn("温柔女声", build_wan_prompt(draft, settings))
        self.assertNotIn("Free shipping", build_wan_prompt(draft, settings))

    def test_reading_captions_does_not_bypass_claim_checks(self):
        row = self.draft_row()
        row["subtitle"] = {"mode": "replace", "style": "底部白字"}
        settings = self.settings("添加英文口播，逐句朗读字幕。\n【字幕】\n1秒–4秒：Free shipping.")
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            draft = self.request(client, settings)
        self.assertFalse(draft.voiceover)
        with self.assertRaises(DraftNeedsReview):
            build_wan_prompt(draft, settings)

    def test_streamed_draft_uses_complete_segment_and_ignores_reasoning(self):
        def handle(request):
            payload = json.loads(request.content)
            self.assertTrue(payload["stream"])
            instruction = payload["messages"][1]["content"][-1]["text"]
            self.assertIn('"end_ms":9999', instruction)
            document = json.dumps({"segments": [self.draft_row()]}, ensure_ascii=False)
            rows = [
                {"choices": [{"delta": {"reasoning_content": "内部分析"}}]},
                {"choices": [{"delta": {"content": document[:12]}}]},
                {"choices": [{"delta": {"content": document[12:]}, "finish_reason": "stop"}]},
                {"choices": [], "usage": {"completion_tokens": 99}},
            ]
            events = "".join(f"data: {json.dumps(row)}\n\n" for row in rows)
            return httpx.Response(200, text=events + "data: [DONE]\n\n", headers={"Content-Type": "text/event-stream"})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            draft = self.request(client, self.settings())
        self.assertEqual(draft.role, "展示包装")
        self.assertEqual(draft.usage[0].tokens, {"completion_tokens": 99})
        self.assertNotIn("内部分析", build_wan_prompt(draft, self.settings()))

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

    def test_original_malay_captions_drive_requested_narration(self):
        row = self.draft_row()
        row["shots"][0]["replacement"] = "100%保留原片构图，保证光影一致。"
        row["voiceover"] = "Different text."
        row["subtitle"] = {"mode": "replace", "style": "底部白字", "cues": [
            {"start_ms": 500, "end_ms": 3000, "text": "Tali ungu."},
            {"start_ms": 4000, "end_ms": 7500, "text": "Cantik sekali."},
        ]}
        brief = "为参考图片产品生成对应视频内容的马来语字幕，字幕的内容要搭配视频镜头；马来语画外音，有感情的朗读字幕。"
        settings = DirectorSettings("MY", "ms", "720p", "9:16", brief, video_mode="happywan")
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            draft = self.request(client, settings)
            self.assertFalse(draft.warnings)
            self.assertEqual(draft.voiceover, "Tali ungu. Cantik sekali.")
            self.assertEqual(draft.edit_spec["voice_window"], {"start_ms": 500, "end_ms": 7500})
            self.assertIn("马来语", build_wan_prompt(draft, settings))
            self.assertNotIn("Different text", build_wan_prompt(draft, settings))
            quiet = self.request(client, self.settings("生成英文字幕，不生成口播。"))
            self.assertFalse(quiet.voiceover)
            self.assertFalse(quiet.warnings)
            row["facts_used"] = ["未经核准的产品承诺"]
            self.assertTrue(self.request(client, settings).edit_spec["draft_pending"])
            row["facts_used"] = []
            for other in ("翻译原字幕，生成马来语字幕", "生成马来语字幕并对齐旧字幕"):
                self.assertTrue(self.request(client, self.settings(other)).edit_spec["subtitle"]["pending"])
            row["subtitle"]["cues"][1]["start_ms"] = 2000
            self.assertTrue(self.request(client, settings).edit_spec["subtitle"]["pending"])
            row["subtitle"]["cues"][1]["start_ms"] = 4000
            row["subtitle"]["cues"][0]["text"] = "RM 99"
            with self.assertRaises(DraftNeedsReview):
                build_wan_prompt(self.request(client, settings), settings)

    def test_unobserved_subtitle_and_unsupported_claim_block_render_prompt(self):
        row = self.draft_row()
        row["shots"][0]["replacement"] = "商品售价 ¥199，使用原镜头突出新包装。"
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

        row["shots"][0]["replacement"] = "test-key"
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            with self.assertRaises(DirectorResponseError):
                self.request(client, self.settings())

    def test_wan_edit_pairs_shots_with_replacements_and_uses_local_time(self):
        row = self.draft_row()
        row["ordinal"] = 2
        row["shots"] = [
            {"start_ms": 0, "end_ms": 1517, "direction": "手持特写", "replacement": "保留握姿，替换挂件。"},
            {"start_ms": 1517, "end_ms": 4701, "direction": "镜头推近", "replacement": "保持指尖遮挡。"},
            {"start_ms": 4701, "end_ms": 7984, "direction": "自然摆动", "replacement": "沿原轨迹摆动。"},
        ]
        outline = DirectorOutline(TimelinePlan((Segment(0, 10000), Segment(10000, 17984))), (), (), (), (), "local_fallback")
        settings = self.settings("无需口播，不添加字幕。")
        with httpx.Client(transport=httpx.MockTransport(lambda _: self.reply({"segments": [row]}))) as client:
            draft = draft_wan_segment(
                client, "test-key", outline=outline, ordinal=2, settings=settings,
                silent_clip_url="https://fixture.example/clip.mp4", reference_has_audio=True,
                product_image_urls=("https://fixture.example/1.jpg", "https://fixture.example/2.jpg"),
            )
        prompt = build_wan_prompt(draft, settings)
        self.assertTrue(prompt.startswith("视频编辑。以 <视频1> 为唯一底片。"))
        self.assertIn("<图片1>", prompt)
        self.assertIn("<图片2>", prompt)
        self.assertNotIn("<图片3>", prompt)
        for span in ("0.000s–1.517s", "1.517s–4.701s", "4.701s–7.984s"):
            self.assertEqual(prompt.count(span), 2)
        self.assertIn("取整余量 7.984s–8.000s 冻结末帧并静音", prompt)
        self.assertIn("本段不生成口播", prompt)
        self.assertIn("本段不新增字幕", prompt)
        self.assertEqual([section.splitlines()[0] for section in prompt.split("\n\n")[1:]],
                         ["一、商品替换", "二、画面文字清除", "三、字幕替换", "四、声音层", "五、画面约束"])

    @staticmethod
    def draft_row():
        return {
            "ordinal": 1, "role": "展示包装",
            "shots": [{"start_ms": 0, "end_ms": 9_999, "direction": "保持原机位，手部转动展示商品。",
                       "replacement": "以商品主图替换包装，保留原动作和接触阴影。"}],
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
    def request(client, settings, *, reference_has_audio=False):
        outline = DirectorOutline(TimelinePlan((Segment(0, 9_999),)), (), (), (), (), "local_fallback")
        return draft_wan_segment(
            client, "test-key", outline=outline, ordinal=1, settings=settings,
            silent_clip_url="https://fixture.example/clip.mp4", reference_has_audio=reference_has_audio,
            product_image_urls=("https://fixture.example/p.jpg",),
        )
