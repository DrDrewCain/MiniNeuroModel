import io
import sqlite3
from contextlib import closing

import pytest

from scripts.edge_demo import record, reward_weights
from scripts.voice_activity import boundaries, raw_frames, BYTES


class FakeDetector:
    def is_speech(self, frame, sample_rate):
        assert sample_rate == 16000
        return bool(frame[0])


def test_voice_requires_sustained_activity_and_closes_on_silence():
    silence, voice = bytes(BYTES), bytes([1]) * BYTES
    frames = [voice] * 2 + [silence] + [voice] * 3 + [silence] * 12
    result = list(boundaries(raw_frames(io.BytesIO(b"".join(frames))), FakeDetector()))
    assert result == [("speech_start", 120), ("speech_end", 360)]
    assert list(boundaries([silence] * 100, FakeDetector())) == []
    with pytest.raises(ValueError):
        list(boundaries([b"bad"], FakeDetector()))


def test_votes_are_idempotent_and_can_change_the_next_recommendation():
    choices = [(-0.3, -0.1), (-0.2, -0.9)]
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE TABLE votes (trial INTEGER PRIMARY KEY, progress REAL, saving REAL)")
        assert record(db, 1, choices, 0)
        assert not record(db, 1, choices, 0)
        rows = db.execute("SELECT progress, saving FROM votes").fetchall()
        assert len(rows) == 1
        def scores(weights):
            return [progress * weights[0] + effort * weights[1] for progress, effort in choices]
        before, after = scores(reward_weights([])), scores(reward_weights(rows))
        assert before[0] < before[1] and after[0] > after[1]
