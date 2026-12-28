# LifeOS in Kanto

In a direct chat, ask “Start my LifeOS review.” Pick an area, describe your current and desired state, and ask the agent to save the resulting plan. Open the document card or the agent’s Library to edit it. Later, ask the same agent “Review my LifeOS plan and suggest one next step.” The review reads your latest saved version and that agent’s active Kanto goals.

Each agent has its own versioned plan. Renaming it in the Library preserves the association. A conflicting save requires the agent to reread the plan. Regular goal suggestions, optional routines and tool approvals follow Kanto’s existing flows.

This integration adapts the TELOS planning structure from [LifeOS](https://github.com/danielmiessler/LifeOS/blob/94bd8f25a2d4375f7e98be17b3a87acee3691be5/LifeOS/install/USER/TELOS/TELOS.md). Kanto supplies document storage and the Hermes tool bridge. The upstream Pulse dashboard, standalone installer and wider skill catalogue are outside this integration. It requires the updated Kanto server on the host and an already configured agent. No additional credentials are required.
