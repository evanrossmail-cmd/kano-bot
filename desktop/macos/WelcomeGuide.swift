import SwiftUI

struct WelcomeGuide:View {
    @EnvironmentObject private var model:Model
    @State private var step = 0
    @State private var saving = false
    let finished:() -> Void
    func finish() {
        saving = true
        Task {
            defer { saving = false }
            do { let _:Receipt = try await model.request("onboarding/done",[:]); await model.connect(); finished() }
            catch { model.error = error.localizedDescription }
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            HStack { ForEach(Array(["Signing in","Your apps","Ready"].enumerated()),id:\.offset) { i,name in
                Label(name,systemImage:i < step ? "checkmark.circle.fill" : String(i+1)+".circle").foregroundStyle(i == step ? .primary : .secondary)
            } }
            Divider()
            if step == 0 {
                Text("Your Kanto Bot account").font(.title.bold())
                Text("Your passphrase signs you in on this Mac. You can also link your Google account.")
                ScrollView { GoogleAccountPanel().frame(maxWidth:.infinity,alignment:.leading) }
            } else if step == 1 {
                Text("Choose the apps your agents can use").font(.title.bold())
                Text("Each app opens its own sign-in page. Choose which agents may use it after you connect.")
                ConnectedAppsView()
            } else {
                Text("Ready to go").font(.title.bold())
                Text("Open an agent to start a conversation. You can change sign-in methods and connected apps in Settings.")
            }
            Spacer()
            HStack { if step > 0 { Button("Back") { step -= 1 } }; Spacer()
                if step < 2 { Button("Skip the guide",action:finish); Button("Continue") { step += 1 } }
                else { Button("Done",action:finish) }
            }.disabled(saving)
        }.padding(28).frame(width:740,height:520).background(Color.canvas).interactiveDismissDisabled()
    }
}
