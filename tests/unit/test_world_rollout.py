import copy

import pytest
import torch
from torch import nn

from src.model.world import MotionWorld


def observations() -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    generator = torch.Generator().manual_seed(11)
    history = torch.rand(3, 6, 4, generator=generator) * 1.6 - .8
    past = torch.rand(3, 5, 2, generator=generator) * 2 - 1
    plan = torch.rand(3, 4, 2, generator=generator) * 2 - 1
    return history, past, plan


@pytest.mark.parametrize("local_fit", [False, True])
def test_a_rollout_keeps_the_fit_mode_it_started_with(local_fit: bool) -> None:
    torch.manual_seed(5)
    world = MotionWorld(width=16, latent=4, local_fit=local_fit)
    untouched = copy.deepcopy(world)
    history, past, plan = observations()

    def switch(module: nn.Module, inputs: tuple[torch.Tensor, ...], output: torch.Tensor) -> None:
        world.local_fit = not local_fit

    world.transition.register_forward_hook(switch)
    with torch.no_grad():
        context = untouched.infer(history, past)
        assert torch.equal(world.rollout(history[:, -1], context, plan),
                           untouched.rollout(history[:, -1], context, plan))
