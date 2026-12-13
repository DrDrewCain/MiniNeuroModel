"""Public routing and playback contracts for the local ground rover."""
import json
from pathlib import Path
import shutil
import subprocess

import pytest

from scripts.world_lab import Lab, Library, THREE, encode
from src.continual.robot_world import Pose
from src.continual.sensor_stream import SONAR, SensorModel
from src.continual.site_drive import route, swept

LAYOUT = dict(extent=[-6., 6., -5., 5.], boxes=[[0., 0., .04, 4., 2.]],
              waypoints=[[-4., 0.], [-1., -3.], [1., -3.], [4., 0.]], edges=[[0,1],[1,2],[2,3]])


def test_continuous_clearance_sees_thin_walls_and_round_corners() -> None:
    assert swept((-5., 0.), (5., 0.), (0., 0., .002, .8, 1.))
    box = (0., 0., 2., 2., 1.)
    assert not swept((1.25, 1.25), (2., 2.), box)
    assert swept((1., 1.4), (1.4, 1.), box)
    assert not swept((1., 1.5), (1.5, 1.), box)


def test_plan_rejects_foreign_layout_invalid_coordinates_and_blocked_goals(tmp_path: Path) -> None:
    lab = Lab(THREE.read_bytes(), Library(tmp_path))
    key = json.loads(lab.register(encode(LAYOUT)))["route_id"]
    good = dict(layout=key, pose=[-4., 0., 0.], goal=[4., 0.])
    invalid: list[dict[str, object]] = [
        dict(layout="unknown"), dict(goal=[True, 1.]), dict(pose=[0., float("nan"), 0.]),
        dict(goal=[0., 0.]), dict(goal=[6., 4.]), dict(boxes=[])]
    for change in invalid:
        with pytest.raises(ValueError):
            lab.plan(json.dumps({**good,**change}).encode())


def test_playback_preserves_the_model_clears_walls_and_centres_on_dock() -> None:
    node = shutil.which("node")
    if node is None:
        raise pytest.skip.Exception("Node is needed for the simulator playback")
    model = SensorModel(SONAR)
    before = encode(model.state())
    track = route(LAYOUT, Pose(-4.,0.,0.), (4.,0.), model)
    assert encode(model.state()) == before
    assert track.decisions > 0
    module = Path(__file__).resolve().parents[2]/"scripts"/"site_drive.js"
    script = f'import {{startTrack,advanceTrack}} from {json.dumps(module.as_uri())};\n' + """
const track=startTrack(JSON.parse(process.argv[1])),p={x:-4,z:0,yaw:0};
let moved=false,done=false;
for(let i=0;i<1400 && !done;i++){
  const last=[p.x,p.z];
  done=advanceTrack(track,p,1/60);
  const d=Math.hypot(p.x-last[0],p.z-last[1]);
  if(moved && !done && !d)throw Error("stopped inside turn");
  if(d)moved=true;
  if(d>.028)throw Error("jump");
  if(Math.hypot(Math.max(0,Math.abs(p.x)-.02),Math.max(0,Math.abs(p.z)-2))<=.32)throw Error("contact");
}
console.log(JSON.stringify([done,p.x,p.z]));
"""
    result = subprocess.run([node, "--input-type=module", "-e", script, json.dumps(track._asdict())],
                            capture_output=True, text=True, check=True)
    assert json.loads(result.stdout) == [True,4.,0.]
