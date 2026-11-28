import pytest

from worker.errors import JobError
from worker.media import parse_probe


def test_phone_rotation_swaps_dimensions():
    data = {
        "format": {"duration": "12.5", "tags": {"creation_time": "2026-11-01T10:00:00.000000Z"}},
        "streams": [
            {"codec_type": "video", "width": 1920, "height": 1080, "avg_frame_rate": "30000/1001",
             "side_data_list": [{"rotation": -90}]},
            {"codec_type": "audio"},
        ],
    }
    m = parse_probe(data)
    assert (m.width, m.height) == (1080, 1920)
    assert m.fps == 29.97
    assert m.has_audio and m.duration_s == 12.5
    assert m.creation_time.year == 2026


def test_timecode_tag_and_no_audio():
    data = {
        "format": {"duration": "3"},
        "streams": [
            {"codec_type": "video", "width": 3840, "height": 2160, "avg_frame_rate": "25/1"},
            {"codec_type": "data", "tags": {"timecode": "01:00:00:00"}},
        ],
    }
    m = parse_probe(data)
    assert m.start_tc == "01:00:00:00" and not m.has_audio and m.fps == 25.0


def test_audio_only_and_bad():
    m = parse_probe({"format": {"duration": "5"}, "streams": [{"codec_type": "audio"}]})
    assert m.fps is None and m.width is None and m.has_audio
    with pytest.raises(JobError):
        parse_probe({"format": {}, "streams": []})
