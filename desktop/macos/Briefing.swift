import SwiftUI

struct News: Decodable {
    struct Preferences: Decodable { struct Interest: Codable, Hashable { let name,kind:String }; let interests:[Interest]; let sourceIds,hiddenSources,mutedTopics:[String] }
    struct Source:Decodable,Identifiable { let id,name:String }
    struct Article: Decodable,Identifiable {
        let id,url,title,excerpt,publisher,topic,reason,sourceId:String
        let publishedAt:Double?
        let read,saved,followed:Bool
        let related:[Article]
    }
    struct Check:Decodable { struct Issue:Decodable { let source,message:String }; let at:Double, added:Int; let errors:[Issue] }
    let refresh:Check?
    let preferences:Preferences
    struct Suggestion:Decodable { let name,why:String }
    let suggestions:[Suggestion]
    let sources:[Source]
    let articles:[Article]
}
struct Briefing: View {
    @EnvironmentObject var model:Model
    @State private var news:News?
    @State private var feed:[Item] = []
    @State private var topics:[Value] = []
    @State private var filter = "For you"
    @State private var article:News.Article?
    @State private var focusedUpdate:Item?
    @State private var interest = ""
    @State private var kind = "topic"
    @State private var busy = false
    @State private var limit = 12
    @State private var personalising = false
    @State private var saved = false
    @State private var tasks:[Value] = []
    @State private var loadError = ""
    private func taskStateLabel(_ state:String) -> String {
        switch state {
        case "done": return "Done"
        case "needs_input": return "Needs input"
        case "failed": return "Failed"
        default: return state.replacingOccurrences(of:"_",with:" ").capitalized
        }
    }
    func load() async throws {
        loadError = ""
        async let stories:News = model.request("news")
        async let updates:Feed = model.request("feed")
        async let work:[Value] = model.request("tasks")
        let result = try await updates
        topics = result.topics; feed = result.items
        (news,tasks) = try await (stories,work.filter { ["done","needs_input","failed"].contains($0.string("state")) })
        if let id = model.requestedItem {
            model.requestedItem = nil
            if let story = news?.articles.first(where:{$0.id == id}) { article = story }
            else if let index = feed.firstIndex(where:{$0.id == id}) { filter = "Agent updates"; limit = max(limit,index+1); focusedUpdate = feed[index] }
            else if id != "briefing" { model.error = "This item is no longer in the briefing." }
        }
    }
    func perform(_ action:@escaping () async throws -> Void) {
        busy = true
        Task { defer { busy = false }; do { try await action(); try await load() } catch { model.report(error) } }
    }
    func change(_ story:News.Article,_ patch:[String:Any]) {
        perform { let _:Receipt = try await model.request("news/" + story.id,patch,method:"PATCH") }
    }
    func preferences(_ patch:[String:Any]) {
        perform { let _:Receipt = try await model.request("news/preferences",patch,method:"PATCH") }
    }
    func follow(_ values:[News.Preferences.Interest]) { preferences(["interests":values.map { ["name":$0.name,"kind":$0.kind] }]) }
    var body: some View {
        RoomPage(title:"Feed",subtitle:"A little perspective, every day",
                 eyebrow:Date.now.formatted(Date.FormatStyle(locale:Locale(identifier:"en_GB"),timeZone:model.timezone).weekday(.wide).day().month(.wide)),
                 heading:"Your briefing",introduction:"The stories you follow. The work moving forward.") {
            Button("Personalise") { personalising.toggle() }
            Button("Refresh briefing") { perform { let _:Receipt = try await model.request("news/refresh",[:]) } }.disabled(busy)
        } content: {
                if let news {
                    if personalising {
                        HStack { TextField("Follow an interest",text:$interest); SquareSegments(label:"Kind",selection:$kind,options:["topic","person","organisation"].map { ($0,$0.capitalized) })
                            Button("Follow") { follow(news.preferences.interests + [.init(name:interest,kind:kind)]); interest = "" }.disabled(interest.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                        }
                        ForEach(news.preferences.interests,id:\.self) { i in HStack { Text(i.name); Spacer(); Button("Unfollow") { follow(news.preferences.interests.filter { $0 != i }) } } }
                        ForEach(news.suggestions,id:\.name) { suggestion in
                            HStack { VStack(alignment:.leading) { Text(suggestion.name); Text(suggestion.why).font(.caption) }
                                Spacer(); Button("Follow") { follow(news.preferences.interests + [.init(name:suggestion.name,kind:"topic")]) }
                            }
                        }
                        ForEach(news.preferences.hiddenSources,id:\.self) { source in Button("Show " + source + " again") { preferences(["hiddenSources":news.preferences.hiddenSources.filter{$0 != source}]) } }
                        ForEach(news.preferences.mutedTopics,id:\.self) { topic in Button("Unmute " + topic) { preferences(["mutedTopics":news.preferences.mutedTopics.filter{$0 != topic}]) } }
                        FeedAssignments(topics:topics,reload:load)
                        DisclosureGroup("News sources") {
                            ForEach(news.sources) { source in Toggle(source.name,isOn:Binding(get:{news.preferences.sourceIds.contains(source.id)},set:{ enabled in
                                var ids = Set(news.preferences.sourceIds); if enabled { ids.insert(source.id) } else { ids.remove(source.id) }; preferences(["sourceIds":Array(ids)])
                            })) }
                        }
                    }
                    HStack {
                        SquareSegments(label:"Filter",selection:$filter,options:["For you","News","Agent updates","Following"].map { ($0,$0) })
                        Toggle("Saved",isOn:$saved)
                    }
                    HStack(spacing:18) {
                        if let owner = model.workspace?.agents.first(where:{$0.isMain}) { CharacterPortrait(agent:owner,size:64,still:true) }
                        VStack(alignment:.leading,spacing:6) {
                            RoomEyebrow(text:"Briefing desk")
                            Text(news.articles.isEmpty ? "Choose your interests and refresh to start your edition." : "\(news.articles.prefix(limit).filter{!$0.read}.count) unread stories in this edition.")
                            Text(feed.isEmpty && tasks.isEmpty ? "Agent findings and important task updates will appear alongside the news." : "\(feed.count + tasks.count) agent updates alongside the news.").foregroundStyle(.secondary)
                        }
                        Spacer(); DiscussItem(section:"feed",id:"briefing",agent:nil,intent:"briefing")
                    }.roomCard()
                    if let check = news.refresh {
                        Text("Last checked " + Date(timeIntervalSince1970:check.at/1000).formatted() + " · \(check.added) new stories").font(.caption)
                        ForEach(check.errors,id:\.source) { issue in Text(issue.source + " · " + issue.message) }
                    } else { Text("Not refreshed yet · Public RSS sources need no API key").font(.caption) }
                    HStack(alignment:.top,spacing:24) {
                    if filter != "Agent updates" {
                        VStack(alignment:.leading,spacing:12) {
                        let filtered = news.articles.filter { article in (!saved || article.saved) && (filter != "Following" || article.followed || (!article.reason.hasPrefix("Discovery") && news.preferences.interests.contains(where:{ article.reason.contains($0.name) }))) }
                        let stories = filter == "News" ? filtered.sorted { ($0.publishedAt ?? 0) > ($1.publishedAt ?? 0) } : filtered
                        if stories.isEmpty {
                            VStack(spacing:10) { Image(systemName:"newspaper").font(.title)
                                Text(saved ? "No saved stories yet" : "Your edition is waiting").font(.headline)
                                Text("News comes from real publisher feeds. Save a story to return to it, or follow a topic, person or organisation.").foregroundStyle(.secondary)
                                Button("Choose interests & sources") { personalising = true }
                            }.frame(maxWidth:.infinity).padding()
                        }
                        ForEach(Array(stories.prefix(limit).enumerated()),id:\.element.id) { i,story in
                            Button { article = story; change(story,["read":true]) } label: {
                                VStack(alignment:.leading,spacing:7) {
                                    Text(story.publisher + " · " + story.topic).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                                    Text(story.title).font(i == 0 ? .system(size:28,weight:.semibold,design:.serif) : .title3.bold())
                                    if i == 0 { Text(story.excerpt) }
                                }.frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            Divider()
                        }
                        if stories.count > limit { Button("More stories") { limit += 12 } } else if !stories.isEmpty { Text("You’re caught up with this edition").font(.caption) }
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }
                    VStack(alignment:.leading,spacing:10) {
                        RoomEyebrow(text:"From your agents"); Text("Work & findings").font(.title3.bold())
                        ForEach(tasks.prefix(6),id:\.identifier) { task in Text(task.string("title")).bold(); Text(taskStateLabel(task.string("state"))).font(.caption).foregroundStyle(.secondary) }
                        ForEach(feed.filter { !saved || $0.saved == true }.prefix(limit)) { item in
                            Text(item.title ?? "").bold(); Text(item.summary ?? "")
                            if let link = item.url, let url = URL(string:link), ["http","https"].contains(url.scheme) { Link(item.source ?? "Original source",destination:url) }
                            Button(item.saved == true ? "Unsave update" : "Save update") { perform { let _:Receipt = try await model.request("feed/items/" + item.id,["saved":item.saved != true],method:"PATCH") } }
                            DiscussItem(section:"feed",id:item.id,agent:item.agentId)
                        }
                        if feed.isEmpty && tasks.isEmpty { Text("No updates yet. Completed tasks, findings and requests for your input appear here.").foregroundStyle(.secondary) }
                    }.frame(maxWidth:filter == "Agent updates" ? .infinity : 220,alignment:.leading)
                    }
                } else if !loadError.isEmpty {
                    Text(loadError).foregroundStyle(.secondary)
                    Button("Retry") { Task { do { try await load() } catch { if !Task.isCancelled { loadError = error.localizedDescription; model.report(error) } } } }
                } else { ProgressView() }
        }.task { do { try await load() } catch { if !Task.isCancelled { loadError = error.localizedDescription; model.report(error) } } }
        .sheet(item:$focusedUpdate) { item in
            VStack(alignment:.leading,spacing:12) {
                Text(item.title ?? "Agent update").font(.title2.bold())
                Text(item.summary ?? "").textSelection(.enabled)
                if let link = item.url, let url = URL(string:link), ["https","http"].contains(url.scheme) { Link(item.source ?? "Original source",destination:url) }
                DiscussItem(section:"feed",id:item.id,agent:item.agentId)
                Button("Done") { focusedUpdate = nil }.keyboardShortcut(.cancelAction)
            }.padding(22).frame(minWidth:560,idealWidth:640)
        }
        .sheet(item:$article) { original in
            let story = news?.articles.first(where:{$0.id == original.id}) ?? original
            ScrollView { VStack(alignment:.leading,spacing:12) {
                HStack { Text(story.publisher); if let date = story.publishedAt { Text(Date(timeIntervalSince1970:date/1000),style:.date) }; Spacer(); Button("Done") { article = nil }.keyboardShortcut(.cancelAction) }
                Text(story.title).font(.largeTitle.bold()); Text(story.excerpt).textSelection(.enabled)
                DiscussItem(section:"feed",id:story.id,agent:nil)
                if !story.reason.isEmpty { Text(story.reason).foregroundStyle(.secondary) }
                if let url = URL(string:story.url), ["https","http"].contains(url.scheme) { Link("Read original reporting",destination:url) }
                ForEach(story.related) { related in if let url = URL(string:related.url), ["https","http"].contains(url.scheme) { Link(related.publisher + " · " + related.title,destination:url) } }
                HStack {
                    Button(story.saved ? "Unsave" : "Save") { change(story,["saved":!story.saved]) }
                    Button(story.followed ? "Unfollow story" : "Follow story") { change(story,["followed":!story.followed]) }
                }.disabled(busy)
                FlowLayout(spacing:8) {
                        Button("More like this") { change(story,["vote":1]) }; Button("Less like this") { change(story,["vote":-1]) }
                        Button("Mute topic") { preferences(["mutedTopics":(news?.preferences.mutedTopics ?? []) + [story.topic]]); article = nil }
                        Button("Hide source") { preferences(["hiddenSources":(news?.preferences.hiddenSources ?? []) + [story.publisher]]); article = nil }
                }.disabled(busy)
            }.padding(24) }.frame(width:740,height:540)
        }
    }
}

struct FeedAssignments:View {
    let topics:[Value], reload:() async throws -> Void
    @EnvironmentObject private var model:Model
    @State private var name = ""
    @State private var agent = ""
    @State private var frequency = "manual"
    @State private var busy = false
    @State private var removing = ""
    func update(_ path:String,_ fields:[String:Any],method:String = "POST") {
        busy = true; Task { defer { busy = false }; do {
            let _:Receipt = try await model.request(path,fields,method:method); try await reload(); name = ""
        } catch { model.report(error) } }
    }
    var body:some View {
        DisclosureGroup("Agent briefings") {
            VStack(alignment:.leading,spacing:10) {
                ForEach(topics,id:\.identifier) { topic in
                    Text(topic.string("topic")).bold()
                    let path = "feed/topics/" + topic.identifier
                    HStack { Button("Refresh") { update(path + "/refresh",[:]) }; Button(topic["muted"].display == "true" ? "Unmute" : "Mute") { update(path,["muted":topic["muted"].display != "true"],method:"PATCH") }; Button("Remove") { removing = path } }
                }
                TextField("Subject for your agent to brief you on",text:$name)
                SquareChoices(label:"Agent",selection:$agent,options:model.agentChoices())
                SquareChoices(label:"Frequency",selection:$frequency,options:["manual","hourly","daily","weekly"].map { ($0,$0.capitalized) })
                Button("Add briefing") { update("feed/topics",["topic":name,"agentId":agent,"frequency":frequency]) }.disabled(name.isEmpty || agent.isEmpty)
            }.disabled(busy)
        }.onAppear { if agent.isEmpty { agent = model.workspace?.agents.first?.id ?? "" } }
        .confirmationDialog("Remove this briefing and its schedule?",isPresented:Binding(get:{!removing.isEmpty},set:{if !$0 {removing = ""}}),presenting:removing) { path in Button("Remove",role:.destructive) { update(path,[:],method:"DELETE") } }
    }
}
