import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import httpx

from app.api.relays import discover, video_rates
from app.editing.timeline import Segment
from app.media.delivery import GeneratedClip, review_generated_clip
from cryptography.fernet import Fernet
from app.providers.director_channel import DirectorChannel
from app.providers.endpoint import ChannelError, normalize_endpoint, public_address
from app.providers.glm import DirectorContentFiltered, DirectorRejected, DirectorResponseError, director_events, request_director_json
from app.providers.relay import Relay
from app.providers.wan3 import VideoRejected, Wan3Client, Wan3Error, Wan3SubmissionUnknown


class Wan3ProtocolTest(unittest.TestCase):
    def test_candidate_must_cover_last_frame_start_within_one_output_frame(self):
        clip = GeneratedClip(Path("candidate.mp4"), Segment(0, 16419, "happywan"))
        for end, accepted in ((16375, True), (16366, True), (16365, False), (None, False)):
            info = SimpleNamespace(video_start_ms=0, video_end_ms=end, frame_rate="24/1",
                                   width=720, height=1280, has_audio=True, audio_end_ms=16384)
            with self.subTest(end=end), patch("app.media.delivery.validate_encoded_video", return_value=info):
                review = review_generated_clip(clip, ratio="9:16", resolution="720p")
                self.assertEqual(review.frames, 493)
                self.assertEqual(not review.blockers, accepted)

    def test_payment_required_rejects_submission_but_not_status_query(self):
        with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(402))) as client:
            wan = Wan3Client(client, "video-key")
            with self.assertRaisesRegex(VideoRejected, "^提交失败，请重试$"):
                wan.submit(prompt="替换商品", seconds=6, resolution="720p", ratio="9:16",
                           images=["https://media.example/p.jpg"], silent_video_url="https://media.example/ref.mp4")
            with self.assertRaisesRegex(Wan3Error, "HTTP 402"):
                wan.get_status("existing_task")

    def test_happywan_single_reference_and_integer_duration(self):
        calls = []

        def handle(request):
            calls.append(json.loads(request.content))
            return httpx.Response(200, json={"id": "task_1"})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            wan = Wan3Client(client, "video-key", model="happywan", video_mode="happywan")
            args = dict(prompt="按全片时间轴替换商品", resolution="1080p", ratio="9:16",
                        images=["https://media.example/product.jpg"], silent_video_url="https://media.example/ref.mp4")
            for seconds in (2, 15, 18, 30, 45):
                self.assertEqual(wan.submit(seconds=seconds, **args), "task_1")
                self.assertEqual(calls[-1], dict(model="happywan", seconds=seconds, prompt=args["prompt"],
                                 resolution="1080p", aspect_ratio="9:16", images=args["images"],
                                 videos=[args["silent_video_url"]]))
            for seconds in (1, 17.067, 46):
                with self.assertRaises(ValueError):
                    wan.submit(seconds=seconds, **args)
            with self.assertRaises(ValueError):
                Wan3Client(client, "video-key").submit(seconds=18, **args)
            self.assertEqual(len(calls), 5)

    def test_happywan_rejection_and_failed_task_do_not_expose_signed_urls(self):
        def handle(request):
            if request.method == "POST":
                return httpx.Response(422, json={"error": {"message": "参考片时长超过渠道限制"}})
            return httpx.Response(200, json={"status": "failed", "error": "https://media.example/?signature=private"})

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            wan = Wan3Client(client, "video-key", model="happywan", video_mode="happywan")
            with self.assertRaisesRegex(VideoRejected, "^提交失败，请检查输入内容或稍后重试。$"):
                wan.submit(prompt="替换商品", seconds=45, resolution="720p", ratio="9:16",
                           images=["https://media.example/p.jpg"], silent_video_url="https://media.example/ref.mp4")
            result = wan.get_status("task_1")
            self.assertEqual(result.status, "failed")
            self.assertIsNone(result.error)

    def test_custom_endpoint_keeps_its_model_and_base_path_through_download(self):
        calls = []

        def handle(request):
            self.assertEqual(request.url.host, "8.8.8.8")
            self.assertEqual(request.headers["Host"], "video.example")
            self.assertEqual(request.extensions["sni_hostname"], "video.example")
            self.assertEqual(request.headers["Authorization"], "Bearer video-key")
            calls.append(request.url.path)
            if request.method == "POST":
                self.assertEqual(json.loads(request.content)["model"], "custom-wan")
                return httpx.Response(200, json={"id": "clip1"})
            if request.url.path.endswith("/content"):
                return httpx.Response(200, content=b"video")
            return httpx.Response(200, json={"status": "completed"})

        factory = httpx.Client
        with factory(trust_env=False) as client, patch("socket.getaddrinfo", return_value=[(0, 0, 0, "", ("8.8.8.8", 443))]), patch(
            "app.providers.endpoint.httpx.Client",
            side_effect=lambda **kwargs: factory(transport=httpx.MockTransport(handle), **kwargs),
        ):
            endpoint = normalize_endpoint("https://video.example/custom/v1/videos/", video=True)
            wan = Wan3Client(client, "video-key", endpoint=endpoint, model="custom-wan")
            task = wan.submit(prompt="展示商品", seconds=5, resolution="720p", ratio="9:16",
                              images=("data:image/jpeg;base64,aGVsbG8=",), silent_video_url="https://media.example/ref.mp4")
            self.assertEqual(wan.get_status(task).status, "completed")
            with wan.open_output(task) as output:
                self.assertEqual(output.read(), b"video")
        self.assertEqual(calls, ["/custom/v1/videos", "/custom/v1/videos/clip1", "/custom/v1/videos/clip1/content"])

    def test_submit_poll_and_download_from_the_original_task(self):
        calls = []

        def handle(request):
            calls.append((request.method, request.url.path))
            self.assertEqual(request.url.host, "api.savorheart.com")
            self.assertEqual(request.headers["Authorization"], "Bearer test-key")
            if request.method == "POST":
                self.assertEqual(
                    json.loads(request.content),
                    {
                        "model": "wan-3.0-value2",
                        "prompt": "保留商品外观和原片动作",
                        "seconds": 11,
                        "resolution": "720p",
                        "aspect_ratio": "9:16",
                        "images": ["data:image/jpeg;base64,aGVsbG8=", "data:image/jpeg;base64,d29ybGQ="],
                        "videos": ["https://media.example/reference.mp4?signature=example"],
                    },
                )
                return httpx.Response(200, json={"id": "video-001"})
            if request.url.path.endswith("/content"):
                return httpx.Response(200, content=b"video bytes")
            return httpx.Response(200, json={"status": "completed", "progress": "100"})

        with httpx.Client(transport=httpx.MockTransport(handle)) as transport:
            wan = Wan3Client(transport, "test-key")
            task_id = wan.submit(
                prompt="保留商品外观和原片动作",
                seconds=11,
                resolution="720p",
                ratio="9:16",
                images=("data:image/jpeg;base64,aGVsbG8=", "data:image/jpeg;base64,d29ybGQ="),
                silent_video_url="https://media.example/reference.mp4?signature=example",
            )
            result = wan.get_status(task_id)
            self.assertEqual((result.status, result.progress), ("completed", 100.0))
            with wan.open_output(task_id) as output:
                self.assertEqual(output.read(), b"video bytes")

        self.assertEqual(
            calls,
            [
                ("POST", "/v1/videos"),
                ("GET", "/v1/videos/video-001"),
                ("GET", "/v1/videos/video-001/content"),
            ],
        )

    def test_ambiguous_submission_is_never_replayed(self):
        for failure in ("network", "task_id", "redirect"):
            with self.subTest(failure=failure):
                calls = []

                def handle(request):
                    calls.append(request.method)
                    if failure == "network":
                        raise httpx.ReadTimeout("uncertain", request=request)
                    if failure == "redirect":
                        return httpx.Response(307, headers={"Location": "https://redirect.example/videos"})
                    return httpx.Response(200, json={"id": "../unexpected"})

                with httpx.Client(transport=httpx.MockTransport(handle), follow_redirects=True) as transport:
                    with self.assertRaises(Wan3SubmissionUnknown):
                        Wan3Client(transport, "test-key").submit(
                            prompt="保留原片动作",
                            seconds=3,
                            resolution="480p",
                            ratio="16:9",
                            images=("data:image/jpeg;base64,aGVsbG8=",),
                            silent_video_url="https://media.example/reference.mp4",
                        )
                self.assertEqual(calls, ["POST"])


class GlmProtocolTest(unittest.TestCase):
    def test_video_prices_keep_resolution_and_billing_mode(self):
        prices = {
            "480p": {"currency": "CNY", "per_video": 2, "per_second": None},
            "720p": {"currency": "CNY", "per_video": 2.5, "per_second": None},
            "1080p": {"currency": "CNY", "per_video": 3, "per_second": None},
        }
        self.assertEqual(video_rates(prices), {"video_call": {"480p": 200, "720p": 250, "1080p": 300}})
        prices["720p"]["per_second"] = 0.12
        self.assertEqual(video_rates(prices)["second"], {"720p": 12})

    def test_custom_model_discovery_does_not_require_worker_credentials(self):
        key = Fernet.generate_key()
        saved = {"endpoint": "https://models.example/v1", "encrypted_key": Fernet(key).encrypt(b"test-key").decode()}
        with patch.dict("os.environ", {"YUMU_WORKER_REQUEST_TIMEOUT_SECONDS": "30", "YUMU_MODEL_ENCRYPTION_KEY": key.decode()}, clear=True), patch.object(
            DirectorChannel, "list_models", return_value=dict.fromkeys(["vision-pro", "models.example", "test-key", "https://models.example/v1"], {}),
        ) as fetch_models:
            self.assertEqual(discover(saved), {"vision-pro": {}})
        self.assertEqual(fetch_models.call_args.args[0].connect, 30)

    def test_custom_channel_lists_models_and_posts_to_the_same_secure_endpoint(self):
        endpoint = normalize_endpoint("https://models.example/custom/v1/chat/completions/")
        channel = DirectorChannel(endpoint, "private-key", "vision-pro")
        calls = []

        def handle(request):
            calls.append((request.method, request.url.path))
            self.assertEqual(request.url.host, "8.8.8.8")
            self.assertEqual(request.headers["Host"], "models.example")
            self.assertEqual(request.extensions["sni_hostname"], "models.example")
            self.assertEqual(request.headers["Authorization"], "Bearer private-key")
            if request.method == "GET":
                return httpx.Response(200, json={"data": [{"id": "vision-pro"}, {"id": "vision-pro"}, {}, {"id": "private-key"}]})
            self.assertEqual(json.loads(request.content)["model"], "vision-pro")
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "{}"}}]})

        factory = httpx.Client
        with factory(trust_env=False) as client, patch("socket.getaddrinfo", return_value=[(0, 0, 0, "", ("8.8.8.8", 443))]), patch(
            "app.providers.endpoint.httpx.Client",
            side_effect=lambda **kwargs: factory(transport=httpx.MockTransport(handle), **kwargs),
        ):
            self.assertEqual(channel.list_models(client.timeout), {"vision-pro": {}})
            request_director_json(client, channel, system_prompt="导演", instruction="分镜", video_url=None, image_urls=[])
            # 兼容端点忽略 stream 而返回普通 JSON 时，直接读取同一次请求的结果。
            result, = director_events(client, channel, system_prompt="导演", instruction="对话", video_url=None, image_urls=[])
            self.assertEqual(result.document, {})
        self.assertEqual(calls, [("GET", "/custom/v1/models")] + [("POST", "/custom/v1/chat/completions")] * 2)

    def test_custom_channel_refuses_private_network_and_credentials_in_endpoint(self):
        for value in ("http://host/v1", "https://user:pass@host/v1", "https://host/v1?key=secret"):
            with self.assertRaises(ChannelError):
                normalize_endpoint(value)
        with self.assertRaises(ChannelError):
            public_address(httpx.URL("https://127.0.0.1/v1"))

    def test_rejection_never_relays_upstream_code_or_message(self):
        for message in ("余额不足", "Bearer test-key", "https://media.example/signed", "SavorHeart", "models.example"):
            with self.subTest(message=message):
                def handle(_):
                    return httpx.Response(429, json={"error": {"code": "1113", "message": message}})

                with httpx.Client(transport=httpx.MockTransport(handle)) as client:
                    with self.assertRaisesRegex(DirectorRejected, "^导演模型请求失败，请稍后重试。$"):
                        self.request(client)

    def stream_chat(self, chunks, finish="stop", update=None):
        def handle(request):
            self.assertTrue(json.loads(request.content)["stream"])
            rows = [{"id": "request-demo", "choices": [{"delta": {"reasoning_content": "隐藏思考"}}]}]
            rows.extend({"choices": [{"delta": {"content": text}}]} for text in chunks)
            if finish:
                rows.append({"choices": [{"delta": {}, "finish_reason": finish}]})
            rows.append({"choices": [], "usage": {"completion_tokens": 9}})
            data = "".join("data: " + json.dumps(row, ensure_ascii=False) + "\n\n" for row in rows)
            raw = (data + "data: [DONE]\n\n").encode()
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  content=(raw[i:i+1] for i in range(len(raw))))

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            yield from director_events(client, "test-key", system_prompt="导演", instruction="分析", video_url=None, image_urls=[], update=update)

    def test_stream_preview_extracts_only_visible_fields(self):
        updates = []
        chunks = ['{"segments":[{"shots":[{"direction":"镜头', '推进","start_ms":0,',
                  '"replacement":"换瓶","end_ms":3000}]}]}']
        result, = self.stream_chat(chunks, update=updates.append)
        self.assertEqual(updates[0]["shots"][0]["direction"], "镜头")
        self.assertEqual(updates[-1]["shots"], result.document["segments"][0]["shots"])
        self.assertNotIn("隐藏思考", str(updates))
        self.assertEqual(result.request_id, "request-demo")
        self.assertEqual(result.usage, {"completion_tokens": 9})
        updates.clear()
        with self.assertRaises(DirectorResponseError):
            list(self.stream_chat(['{"summary":"近景', 'test-', 'key"}'], update=updates.append))
        self.assertEqual(updates[-1]["summary"], "近景")

    def test_stream_yields_reply_before_brief_and_questions(self):
        chunks = ['{"rep', 'ly":"主图', '为白色', '，保留手部。","questions":[{"question":"字幕？",',
                  '"options":["保留","去除"]}],"brief":"保持遮挡"}']
        stream = self.stream_chat(chunks)
        self.assertEqual(next(stream), "主图")
        self.assertEqual(next(stream), "为白色")
        self.assertEqual(next(stream), "，保留手部。")
        result, = stream
        self.assertEqual(result.document["questions"][0]["options"], ["保留", "去除"])
        self.assertEqual(result.document["brief"], "保持遮挡")

    def test_stream_rejects_cutoff_filtered_and_split_secrets(self):
        for reason in (None, "length", "content_filter"):
            with self.subTest(reason=reason), self.assertRaises(
                DirectorContentFiltered if reason == "content_filter" else DirectorResponseError,
            ):
                list(self.stream_chat(['{"reply":"商品","brief":"替换"}'], reason))
        for prefix, rest in (("test-", "key"), ("htt", "ps://media.example/signed"), ("da", "ta:video"),
                             ("SavOr", "Heart"), ("open.big", "model.cn"), ("赏", "心"), ("见微", "灵矩")):
            stream = self.stream_chat(['{"reply":"安全', prefix, rest, '"}'])
            self.assertEqual(next(stream), "安全")
            with self.assertRaises(DirectorResponseError):
                next(stream)

    def test_standard_api_sends_video_followed_by_images_and_reads_json_usage(self):
        def handle(request):
            self.assertEqual(str(request.url), "https://open.bigmodel.cn/api/paas/v4/chat/completions")
            self.assertEqual(request.headers["Authorization"], "Bearer test-key")
            payload = json.loads(request.content)
            self.assertEqual(payload["model"], "glm-5.3-flash")
            self.assertFalse(payload["stream"])
            self.assertEqual(payload["response_format"], {"type": "json_object"})
            self.assertEqual(payload["messages"][1]["content"][:2], [
                {"type": "video_url", "video_url": {"url": "https://media.example/source.mp4"}},
                {"type": "image_url", "image_url": {"url": "https://media.example/product.jpg"}},
            ])
            return httpx.Response(200, json={
                "id": "chat-001",
                "choices": [{"finish_reason": "stop", "message": {"content": '{"shots": []}'}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 4},
            })

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            response = self.request(client)
        self.assertEqual(response.document, {"shots": []})
        self.assertEqual(response.request_id, "chat-001")
        self.assertEqual(response.usage, {"prompt_tokens": 12, "completion_tokens": 4})

    def test_timeout_is_distinct_from_invalid_model_output(self):
        def handle(request):
            raise httpx.ReadTimeout("test-key", request=request)

        with httpx.Client(transport=httpx.MockTransport(handle)) as client:
            with self.assertRaisesRegex(DirectorResponseError, "超时") as caught:
                self.request(client)
        self.assertNotIn("test-key", str(caught.exception))

    def test_truncated_or_non_object_plan_is_rejected(self):
        cases = (("length", "{}", "截断"), ("stop", "[]", "JSON 对象"),
                 ("stop", '{"incomplete"', "有效 JSON"), ("stop", "", "正文"))
        for reason, content, expected in cases:
            with self.subTest(reason=reason, content=content):
                def handle(_):
                    return httpx.Response(200, json={
                        "choices": [{"finish_reason": reason, "message": {"content": content}}]
                    })

                with httpx.Client(transport=httpx.MockTransport(handle)) as client:
                    with self.assertRaisesRegex(DirectorResponseError, expected):
                        self.request(client)

    @staticmethod
    def request(client):
        return request_director_json(
            client,
            "test-key",
            system_prompt="你是电商视频导演",
            instruction="规划结构化编辑方案",
            video_url="https://media.example/source.mp4",
            image_urls=("https://media.example/product.jpg",),
        )


class RelayProtocolTest(unittest.TestCase):
    def setUp(self):
        self.client = httpx.Client()
        self.addCleanup(self.client.close)
        self.responses = []
        self.requests = []

        def handle(request):
            self.requests.append(request)
            return self.responses.pop(0)

        self.enterContext(patch("app.providers.endpoint.public_address", return_value="192.0.2.1"))
        self.enterContext(patch("app.providers.endpoint.httpx.Client", side_effect=lambda **kwargs:
                                client_type(transport=httpx.MockTransport(handle), **kwargs)))
        client_type = type(self.client)
        self.options = {"seconds": "6", "resolution": "720p", "ratio": "16:9"}

    def relay(self, provider, unit=None):
        return Relay(self.client, "test-key", {
            "provider": provider, "endpoint": "https://relay.example/v1", "model": "video", "unit": unit,
        })

    def test_unavailable_video_model_is_identified_without_echoing_the_response(self):
        relay = self.relay("savorheart")
        relay.model = "happywan"
        ref = uuid4()
        self.responses.append(httpx.Response(400, json={"error": {
            "type": "invalid_request_error", "code": "invalid_request",
            "message": "当前模型 happywan 暂时不可用，请换其他模型或稍后重试 https://relay.example/test-key",
        }}))
        with self.assertRaises(VideoRejected) as raised:
            relay.video(ref, "测试", [], self.options)
        self.assertEqual(str(raised.exception), "当前视频模型暂时不可用，请更换模型或稍后重试。未取得视频任务号（HTTP 400）。")
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0].headers["X-Client-Submission-Id"], str(ref))

    def test_video_rejection_separates_rate_limits_from_input_errors(self):
        relay = self.relay("savorheart")
        for status, reason in [(400, "校验"), (415, "格式"), (429, "频繁")]:
            self.responses.append(httpx.Response(status, json={"error": {"message": "test-key"}}))
            with self.assertRaisesRegex(VideoRejected, reason) as raised:
                relay.video(uuid4(), "测试", [], self.options)
            self.assertIn(f"HTTP {status}", str(raised.exception))
            self.assertNotIn("test-key", str(raised.exception))

    def test_insufficient_balance_rejects_video_without_disclosing_channel_details(self):
        relay = self.relay("savorheart")
        for response in (
            httpx.Response(402),
            httpx.Response(403, json={"error": {"code": "insufficient_user_quota", "message": "test-key"}}),
            httpx.Response(500, json={"error": {"message": "账户余额不足，请充值"}}),
            httpx.Response(200, json={"code": "insufficient_balance"}),
        ):
            with self.subTest(status=response.status_code):
                self.responses.append(response)
                with self.assertRaisesRegex(VideoRejected, "^提交失败，请重试$"):
                    relay.video("order_1", "测试", [], self.options)
        self.assertEqual(len(self.requests), 4)

    def test_submission_without_definite_rejection_still_needs_review(self):
        relay = self.relay("savorheart")
        for response in (
            httpx.Response(502, text="Bad Gateway"),
            httpx.Response(400, json={"id": "existing_task", "error": {"message": "当前模型 video 暂时不可用"}}),
            httpx.Response(402, json={"id": "existing_task"}),
            httpx.Response(200, json={"status": "queued"}),
        ):
            self.responses.append(response)
            with self.assertRaises(Wan3SubmissionUnknown):
                relay.video("order_1", "测试", [], self.options)
        self.assertEqual(len(self.requests), 4)

    def test_query_balance_error_needs_explicit_task_failure(self):
        relay = self.relay("savorheart")
        self.responses.extend([
            httpx.Response(402),
            httpx.Response(200, json={"error": {"message": "余额不足"}}),
            httpx.Response(200, json={"status": "failed", "error": {"type": "insufficient_quota"}}),
        ])
        with self.assertRaises(httpx.HTTPStatusError):
            relay.get_status("existing_task")
        with self.assertRaises(Wan3SubmissionUnknown):
            relay.get_status("existing_task")
        result = relay.get_status("existing_task")
        self.assertEqual((result.status, result.error), ("failed", "提交失败，请重试"))

    def test_beef_preserves_task_ref_and_waits_for_delivery(self):
        relay = self.relay("beeftv")
        self.responses.extend([
            httpx.Response(202, json={"status": "queued"}),
            httpx.Response(200, json={"status": "in_progress", "error": {"code": "media_delivery_pending"}}),
            httpx.Response(200, json={"status": "failed", "error": {"user_message": "输入格式错误"}}),
        ])
        ref = str(uuid4())
        self.assertEqual(relay.video(ref, "测试", [], self.options), ref)
        self.assertEqual(json.loads(self.requests[0].content)["task_ref"], ref)
        self.assertIsNone(relay.poll(ref))
        self.assertEqual(self.requests[-1].url.path, "/v1/media/tasks/" + ref)
        with self.assertRaisesRegex(VideoRejected, "^生成失败，请检查输入内容或稍后重试。$"):
            relay.poll(ref)

    def test_g7_upload_and_submit_file_id(self):
        relay = self.relay("g7zy", "video_call")
        self.responses.extend([
            httpx.Response(200, json={"files": [{"upload_url": "https://upload.example/file"}]}),
            httpx.Response(200, json={"file_id": "product"}),
            httpx.Response(202, json={"id": "vid_1", "status": "processing"}),
        ])
        refs = relay.prepare([(b"sample", "image/png")])
        self.assertEqual(relay.video("order_1", "测试", refs, self.options), "vid_1")
        self.assertNotIn("authorization", self.requests[1].headers)
        self.assertEqual(self.requests[1].content, b"sample")
        self.assertEqual(self.requests[2].headers["Idempotency-Key"], "order_1")
        self.assertEqual(json.loads(self.requests[2].content)["files"], [{"file_id": "product"}])
        self.assertEqual(json.loads(self.requests[2].content)["billing_mode"], "per_video")

    def test_g7_second_billing_and_rejection(self):
        self.responses.append(httpx.Response(400, json={"error": {"code": "VIDEO_BILLING_MODE_UNSUPPORTED"}}))
        with self.assertRaisesRegex(VideoRejected, "计费方式"):
            self.relay("g7zy", "second").video(uuid4(), "测试", [], self.options)
        self.assertEqual(json.loads(self.requests[-1].content)["billing_mode"], "per_second")

    def test_savorheart_redirect_never_forwards_key(self):
        self.responses.extend([
            httpx.Response(302, headers={"location": "https://media.example/final"}),
            httpx.Response(200, content=b"result", headers={"content-type": "video/mp4"}),
        ])
        self.assertEqual(self.relay("savorheart").read_output({"task": "vid_1"}), (b"result", "video/mp4"))
        self.assertIn("authorization", self.requests[0].headers)
        self.assertNotIn("authorization", self.requests[1].headers)
