package
{
    import flash.display.DisplayObjectContainer;
    import flash.display.Sprite;
    import flash.events.MouseEvent;
    import flash.text.TextField;
    import flash.external.ExternalInterface;
    import fixture.StrongEvent;
    import fixture.StrongBlocker;
    import com.tencent.morefun.framework.apf.core.facade.Facade;
    import fixture.StrongEnvironment;
    import fixture.StrongFixtureButton;
    import com.tencent.morefun.naruto.plugin.befallDungeon.view.window.BefallDungeonChallengeWindow;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import com.tencent.morefun.naruto.plugin.ui.layer.LayerManager;
    import hud.data.ActivityHubConfig;
    import narutoos.daily.DailyQueue;
    import narutoos.daily.DailyAssistant;
    import narutoos.daily.IDailyTask;
    import narutoos.daily.BrStrongRun;
    import narutoos.daily.CnStrongRun;
    import narutoos.daily.CnQuizRun;
    import com.tencent.morefun.naruto.plugin.quiz.view.QuizPanel;
    import com.tencent.morefun.naruto.plugin.quiz.command.RequestQuizRewardCommand;
    import flash.display.MovieClip;
    import flash.events.Event;
    import fixture.QueueHandoffTask;
    import flash.utils.getQualifiedClassName;
    import flash.utils.getTimer;
    import task.commands.HrefEventCommand;
    import base.ApplicationData;
    import com.tencent.morefun.naruto.model.event.ModelEvent;
    import def.ModelDef;
    import user.def.UserStateDef;
    import com.tencent.morefun.naruto.plugin.ui.tips.TipsManager;

    public final class StrongFixture extends Sprite
    {
        public static var current:StrongFixture;
        private var owner:Sprite;
        private var run:IDailyTask;
        private var windowProgress:Object;
        private var phase:String = "";
        private var startClicks:int;
        private var resultExitClicks:int;
        private var awardClicks:int;
        private var scoreClicks:int;
        private var finished:Array = [];
        private var progress:Array = [];
        private var resultKind:String = "";
        private var queue:DailyQueue;
        private var queueStarted:Array = [];
        private var handoff:Object;
        private var eventOrder:Array = [];
        private var observedDifficulty:String;
        private var blocker:StrongBlocker;
        private var delayPanel:Boolean;
        private var brazil:Boolean;
        private var quizBox:QuizPanel;
        private var quizSignalMode:String;
        private var quizRewardCommand:RequestQuizRewardCommand;
        private var quizCloseRequested:Boolean;
        private var delayResultExit:Boolean;

        public function StrongFixture()
        {
            current = this;
            ExternalInterface.addCallback("perform", perform);
            ExternalInterface.addCallback("selectRole", selectRole);
            owner = new Sprite();
            addChild(owner);
            addChild(LayerManager.singleton.findLayerByName("GameTip"));
            ActivityHubConfig.instance.enabled = true;
            StrongEnvironment.reset();
            StrongEnvironment.target = this;
            HrefEventCommand.navigationTarget = this;
            var keepDefinitions:Array = [ApplicationData.singleton, ModelEvent.UPDATE, ModelDef.TEAM,
                UserStateDef.ACTION_CAN_WALK_TO_DEST, TipsManager.singleton];
        }

        private function selectRole(action:String, region:String = "cn", role:int = 0):String
        {
            var assistant:DisplayObjectContainer = owner.getChildByName("narutoosDailyAssistant") as DisplayObjectContainer;
            if (action == "rebuild")
            {
                owner.removeChild(assistant);
                return "";
            }
            if (action == "open")
            {
                var player:Object = ApplicationData.singleton.selfInfo;
                player.uin = role < 0 ? 0 : 761;
                player.svrId = 31;
                player.role = role;
                if (region == "br") DailyAssistant.installBR(owner, 0, 0);
                else DailyAssistant.install(owner, 0, 0);
                assistant = owner.getChildByName("narutoosDailyAssistant") as DisplayObjectContainer;
                var controls:DisplayObjectContainer = assistant.getChildByName("dailyControls") as DisplayObjectContainer;
                controls.getChildByName("entry").dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
            }
            var modal:DisplayObjectContainer = stage.getChildByName("dailyAssistantModal") as DisplayObjectContainer;
            var panel:DisplayObjectContainer = modal.getChildByName("panel") as DisplayObjectContainer;
            if (action == "run")
            {
                if (panel.getChildByName("strong").accessibilityProperties.description == "未勾选")
                    panel.getChildByName("strong").dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
                if (panel.getChildByName("autoModeAfterDaily").accessibilityProperties.description == "已勾选")
                    panel.getChildByName("autoModeAfterDaily").dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
                panel.getChildByName("execute").dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
            }
            else if (action == "close")
                panel.getChildByName("close").dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
            return TextField(panel.getChildByName("status")).text;
        }

        private function perform(action:String, value:String = ""):Object
        {
            if (action == "begin" || action == "resume")
            {
                unblock();
                if (run != null) run.cancel();
                if (action == "begin") windowProgress = {};
                StrongEnvironment.reset();
                finished = [];
                progress = [];
                startClicks = 0;
                resultExitClicks = 0;
                awardClicks = 0;
                scoreClicks = 0;
                resultKind = "";
                observedDifficulty = null;
                eventOrder = [];
                brazil = value.indexOf("BR") >= 0;
                phase = value;
                StrongEnvironment.delayStartAck = value == "delayedStart";
                StrongEnvironment.delayScorePanel = value == "delayedScore" || value.indexOf("noRewardPending") == 0;
                StrongEnvironment.emptyQuery = value == "empty";
                ActivityHubConfig.instance.enabled = value != "blocked" && value != "unknown";
                ActivityHubConfig.instance.disabledTip = value == "unknown" ? "" : "该难度65级后开启";
                delayPanel = value.indexOf("delayedPanel") == 0;
                delayResultExit = value == "slowResult";
                ApplicationData.singleton.isFightLock = value.indexOf("mapLock") == 0;
                ApplicationData.singleton.selfInfo.state.canWalk = value.indexOf("mapWalk") != 0;
                StrongEnvironment.battle.isFighting = value == "foreignFight";
                Facade.getInstance().model.retrieveModel(ModelDef.TEAM).isJoined = value == "joined" || value.indexOf("Joined") >= 0;
                if (value.indexOf("existingBlocked") == 0) openNativeChallenge();
                run = newStrong(onFinished, onProgress, windowProgress);
                run.start();
            }
            else if (action == "retry")
            {
                if (run != null) run.cancel();
                run = newStrong(onFinished, onProgress, windowProgress);
                run.start();
            }
            else if (action == "queue")
            {
                unblock();
                if (run != null) run.cancel();
                StrongEnvironment.reset();
                finished = [];
                progress = [];
                startClicks = resultExitClicks = awardClicks = scoreClicks = 0;
                queueStarted = [];
                handoff = null;
                observedDifficulty = null;
                eventOrder = [];
                run = null;
                brazil = value.indexOf("BR") >= 0;
                phase = value;
                ActivityHubConfig.instance.enabled = true;
                queue = new DailyQueue(createQueueTask, onProgress, onQueueFinished);
                queue.start(["strong", "after"]);
            }
            else if (action == "sequence" || action == "sequenceClaimLate" || action == "sequenceCloseLate")
            {
                if (run != null) run.cancel();
                StrongEnvironment.reset();
                finished = [];
                progress = [];
                startClicks = resultExitClicks = awardClicks = scoreClicks = 0;
                queueStarted = [];
                handoff = null;
                eventOrder = [];
                run = null;
                brazil = false;
                quizSignalMode = action == "sequenceClaimLate" ? "claimLate" :
                    (action == "sequenceCloseLate" ? "closeLate" : "normal");
                quizRewardCommand = null;
                quizCloseRequested = false;
                queue = new DailyQueue(createSequenceTask, onProgress, onQueueFinished);
                queue.start(["quiz", "strong", "after"]);
            }
            else if (action == "quizClaim" && quizRewardCommand != null)
                quizRewardCommand.dispatchEvent(new Event("finish"));
            else if (action == "quizClaimFail" && quizRewardCommand != null)
                quizRewardCommand.dispatchEvent(new Event("faild"));
            else if (action == "quizClose") closeQuiz();
            else if (action == "cancel" && run != null) run.cancel();
            else if (action == "result") { resultKind = value; StrongEnvironment.showResult(value); }
            else if (action == "settled") StrongEnvironment.settleWithoutPanel();
            else if (action == "lateAward") StrongEnvironment.showLateAward();
            else if (action == "requestAward") StrongEnvironment.requestAward();
            else if (action == "awardPanel") StrongEnvironment.showAwardPanel();
            else if (action == "delayScore") StrongEnvironment.delayScorePanel = value == "on";
            else if (action == "scorePanel") StrongEnvironment.showScorePanel();
            else if (action == "coveredScorePanel")
            {
                StrongEnvironment.showScorePanel();
                blocker = new StrongBlocker();
                addChild(blocker);
                BoxManager.underlying = StrongEnvironment.box;
                BoxManager.current = blocker;
            }
            else if (action == "finishResultExit") StrongEnvironment.closeResultAndShowAwards();
            else if (action == "blockResult" || action == "nonModal")
            {
                blocker = new StrongBlocker();
                blocker.modal = action != "nonModal";
                addChild(blocker);
                BoxManager.underlying = BoxManager.current;
                BoxManager.current = blocker;
                StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxShow", null, blocker));
                StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxShowed", null, blocker));
            }
            else if (action == "ackStart") StrongEnvironment.acknowledgeBattleStart();
            else if (action == "award") StrongEnvironment.closeResultAndShowAwards();
            else if (action == "mapLock") ApplicationData.singleton.isFightLock = true;
            else if (action == "mapWalkBlocked") ApplicationData.singleton.selfInfo.state.canWalk = false;
            else if (action == "mapReady")
            {
                ApplicationData.singleton.isFightLock = false;
                ApplicationData.singleton.selfInfo.state.canWalk = true;
            }
            else if (action == "panelReady") { delayPanel = false; openNativeChallenge(); }
            else if (action == "buttonReady") StrongEnvironment.box.content.startBtn.enabled = true;
            else if (action == "unblock") unblock();
            else if (action == "closePopup") StrongEnvironment.closeScore();
            else if (action == "snapshot") {}
            return snapshot();
        }

        public function openedChallenge():void { startClicks++; }

        public function onStartButton():void
        {
            startClicks++;
            if (phase == "expired" || phase == "expiredBR") StrongEnvironment.showClosedTip(phase == "expiredBR");
            else StrongEnvironment.startBattle();
        }

        public function onBattleResultExit():void
        {
            resultExitClicks++;
            record("result.exit");
            if (!delayResultExit) StrongEnvironment.closeResultAndShowAwards();
        }

        public function onAwardButton():void
        {
            awardClicks++;
            record("award.click");
            StrongEnvironment.closeAwardAndShowScore();
        }

        public function onScoreButton():void
        {
            scoreClicks++;
            record("score.click");
            StrongEnvironment.beginScoreHide();
        }

        public function openNativeChallenge():void
        {
            if (delayPanel) return;
            var box:BefallDungeonChallengeWindow = new BefallDungeonChallengeWindow(ActivityHubConfig.instance.enabled);
            if (phase.indexOf("delayedButton") == 0) { box.content.startBtn.enabled = false; box.content.startBtn.tip = ""; }
            observedDifficulty = box.content.selectedDifficulty;
            addChild(box);
            StrongEnvironment.box = box;
            BoxManager.current = box;
            StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxShow", null, box));
            StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxShowed", null, box));
            record("challenge.show");
            StrongEnvironment.queryChallenge();
            if (phase.indexOf("existingBlocked") == 0)
            {
                blocker = new StrongBlocker();
                addChild(blocker);
                BoxManager.underlying = box;
                BoxManager.current = blocker;
            }
        }

        public function openQuiz():void
        {
            var content:MovieClip = new MovieClip();
            var reward:MovieClip = new MovieClip();
            reward.visible = true;
            var rewardButton:StrongFixtureButton = new StrongFixtureButton();
            rewardButton.enabled = true;
            reward.rewardButton = rewardButton;
            reward.addChild(rewardButton);
            content.rewardArea = reward;
            content.addChild(reward);
            var closeButton:StrongFixtureButton = new StrongFixtureButton();
            content.closeButton = closeButton;
            content.addChild(closeButton);
            quizBox = new QuizPanel("QuizPanel", content);
            addChild(quizBox);
            BoxManager.current = quizBox;
            rewardButton.addEventListener("click", function(event:Event):void
            {
                quizRewardCommand = new RequestQuizRewardCommand();
                Facade.getInstance().commandManager.dispatchEvent(new StrongEvent("commandRequest", quizRewardCommand));
                record("quiz.claim.request");
                quizRewardCommand.dispatchEvent(new Event("loadingEnd"));
                if (quizSignalMode == "claimLate") closeQuiz();
                else quizRewardCommand.dispatchEvent(new Event("finish"));
            });
            closeButton.addEventListener("click", function(event:Event):void
            {
                quizCloseRequested = true;
                record("quiz.close.request");
                if (quizSignalMode != "closeLate") closeQuiz();
            });
            StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxShow", null, quizBox));
            StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxShowed", null, quizBox));
            record("quiz.show");
        }

        private function closeQuiz():void
        {
            if (quizBox == null || quizBox.parent == null) return;
            StrongEnvironment.boxEvents.dispatchEvent(new StrongEvent("boxHided", null, quizBox));
            quizBox.parent.removeChild(quizBox);
            BoxManager.current = null;
            record("quiz.closed");
        }

        private function unblock():void
        {
            if (blocker == null) return;
            if (blocker.parent) blocker.parent.removeChild(blocker);
            BoxManager.current = BoxManager.underlying;
            BoxManager.underlying = null;
            blocker = null;
        }

        public function record(value:String):void { eventOrder.push(value); }

        private function onFinished(status:String, message:String):void { finished.push({status:status, message:message}); }
        private function onProgress(message:String):void { progress.push(message); }
        private function onQueueFinished(message:String):void { finished.push({status:"queue", message:message}); }

        private function createQueueTask(id:String, done:Function, report:Function, next:Boolean):IDailyTask
        {
            queueStarted.push(id);
            if (id == "strong")
            {
                run = newStrong(done, report);
                return run;
            }
            return new QueueHandoffTask(owner, done, recordHandoff, scoreHideFinished);
        }

        private function createSequenceTask(id:String, done:Function, report:Function, next:Boolean):IDailyTask
        {
            queueStarted.push(id);
            if (id == "quiz") return new CnQuizRun(owner, done, report);
            if (id == "strong")
            {
                run = newStrong(done, report);
                return run;
            }
            return new QueueHandoffTask(owner, done, recordHandoff, scoreHideFinished);
        }

        private function recordHandoff(value:Object):void { handoff = value; }
        private function newStrong(done:Function, report:Function, state:Object = null):IDailyTask
        {
            var timeout:int = phase.indexOf("noReward") == 0 && phase.indexOf("noRewardShort") != 0 ? 60000 : 3000;
            return brazil ? new BrStrongRun(owner, done, report, state, timeout) :
                new CnStrongRun(owner, done, report, state, timeout);
        }
        public function scoreHideFinished():Boolean { return eventOrder.indexOf("score.boxHided") >= 0; }

        private function snapshot():Object
        {
            var debug:Object = {};
            var panel:Object = StrongEnvironment.box;
            if (stage != null)
            {
                var layer:Object = stage.getChildByName("fightUI");
                if (layer != null && layer.numChildren > 0)
                {
                    var battle:Object = layer.getChildAt(0);
                    var hud:Object = battle.numChildren > 0 ? battle.getChildAt(0) : null;
                    var resultPos:Object = hud != null && "resultPos" in hud ? hud.resultPos : null;
                    var wrapper:Object = resultPos != null && resultPos.numChildren > 0 ? resultPos.getChildAt(0) : null;
                    var ui:Object = wrapper != null && wrapper.view != null ? wrapper.view.ui : null;
                    if (ui != null) debug = {ui:getQualifiedClassName(ui), visible:ui.visible,
                        primary:buttonState(ui.defaultOkButton), alternate:buttonState(ui.okButton)};
                }
            }
            return {running:run != null && run.running, assistantRunning:stage.getChildByName("narutoosDailyRuntimeControls") != null,
                startClicks:startClicks,
                resultExitClicks:resultExitClicks, awardClicks:awardClicks, scoreClicks:scoreClicks,
                resultKind:resultKind,
                difficulty:observedDifficulty,
                phase:phase, finished:finished, progress:progress, queueStarted:queueStarted,
                handoff:handoff, eventOrder:eventOrder, fightUi:debug,
                panel:panel == null ? null : {name:getQualifiedClassName(panel), isShow:panel.isShow,
                    isShowing:panel.isShowing, onStage:panel.stage != null},
                fighting:StrongEnvironment.battle.isFighting, clock:getTimer()};
        }

        private function buttonState(button:Object):Object
        {
            return button == null ? null : {type:getQualifiedClassName(button), visible:button.visible,
                enabled:button.enabled, mouseEnabled:button.mouseEnabled, onStage:button.stage != null,
                clickListener:button.hasEventListener("click")};
        }
    }
}
