import SwiftUI

struct NewNativeAgent: View {
    @EnvironmentObject var model: Model
    let count: Int
    let created: (Agent) -> Void

    var body: some View {
        AgentForm(count: count) {
            try await model.request("agent-presets", method: "GET")
        } submit: { fields, specialists, pinned in
            var payload: [String: Any] = fields
            payload["pinned"] = pinned
            if !specialists.isEmpty { payload["specialists"] = specialists }
            let agent: Agent = try await model.request("agents", payload)
            await model.connect()
            created(agent)
        }
        .background(Color.detailBody).frame(width: 920, height: 680)
    }
}
