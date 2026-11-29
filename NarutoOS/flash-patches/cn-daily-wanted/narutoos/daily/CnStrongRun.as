package narutoos.daily
{
    import flash.display.DisplayObjectContainer;
    import flash.display.InteractiveObject;
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.events.IEventDispatcher;
    import flash.events.MouseEvent;
    import flash.events.TimerEvent;
    import flash.text.TextField;
    import flash.utils.getDefinitionByName;
    import flash.utils.getQualifiedClassName;
    import flash.utils.Timer;

    /** Completes one Strong Coming battle by using the game's own controls. */
    public final class CnStrongRun implements IDailyTask
    {
        private static const IS_BR:Boolean = false;
        private static const ACTIVITY_ID:int = 55096;
        private static const CHALLENGE_WINDOW:String =
            "com.tencent.morefun.naruto.plugin.befallDungeon.view.window::BefallDungeonChallengeWindow";
        private static const AWARD_PANEL:String =
            "com.tencent.morefun.naruto.plugin.befallDungeon.view.window::BefallDungeonAwardPanel";
        private static const SCORE_PANEL:String =
            "com.tencent.morefun.naruto.plugin.befallDungeon.view.window::BefallDungeonScorePanel";
        private static const PVE_START_COMMAND:String = "battle.command::RequestPveFightStartCommand";
        private static const BEFALL_QUERY_COMMAND:String =
            "com.tencent.morefun.naruto.plugin.befallDungeon.command::BefallDungeonQueryCommand";
        private static const AWARD_OPEN_COMMAND:String = "befallDungeon.command::OpenBefallDungeonAwardCommand";
        private static const SCORE_OPEN_COMMAND:String = "befallDungeon.command::OpenBefallDungeonScoreCommand";
        private static const BATTLE_MODEL:String = "battleStart";
        private static const UNREADABLE_MODAL:String = "__unreadable_modal_list__";
        private static const POLL_INTERVAL:int = 120;
        private static const NAVIGATION_TIMEOUT:int = 45000;
        private static const START_TIMEOUT:int = 30000;
        private static const FIGHT_TIMEOUT:int = 600000;
        private static const RETURN_TIMEOUT:int = 60000;
        private static const NO_REWARD_WAIT:int = 10000;

        private var owner:Sprite;
        private var onFinished:Function;
        private var onProgress:Function;
        private var windowProgress:Object;
        private var timer:Timer;
        private var boxEvents:IEventDispatcher;
        private var commandEvents:IEventDispatcher;
        private var battleEvents:IEventDispatcher;
        private var battleUpdateEvent:String;
        private var application:Object;
        private var battleInfo:Object;
        private var navigation:Object;
        private var challengeBox:Object;
        private var awardBox:Object;
        private var scoreBox:Object;
        private var closingAwardBox:Object;
        private var closingScoreBox:Object;
        private var startCommand:Object;
        private var queryCommand:Object;
        private var queryFinishedEvent:String;
        private var awardCommand:Object;
        private var scoreCommand:Object;
        private var phase:String;
        private const noRewardWait:Timer = new Timer(NO_REWARD_WAIT, 1);
        private const deadline:Timer = new Timer(NAVIGATION_TIMEOUT, 1);
        private var clickedStart:Boolean;
        private var startExecuted:Boolean;
        private var battleStarted:Boolean;
        private var resultSeen:Boolean;
        private var fightResultDeadlineRefreshed:Boolean;
        private var clickedAward:Boolean;
        private var clickedScore:Boolean;
        private var resultInstance:Object;
        private var clickedResultExit:Boolean;
        private var pendingAward:Boolean;
        private var pendingScore:Boolean;
        private var awardObserved:Boolean;
        private var scoreExpected:Boolean;
        private var scoreObserved:Boolean;
        private var tailComplete:Boolean;
        private var blockedReason:String;
        private var lastReport:String;
        private var lastBlockReason:String;
        private var returnTimeout:int;
        private var logger:DailyTrace;

        public function CnStrongRun(owner:Sprite, finished:Function, progress:Function,
                                  windowProgress:Object = null, settlementTimeout:int = RETURN_TIMEOUT, logger:DailyTrace = null)
        {
            this.owner = owner;
            this.onFinished = finished;
            this.onProgress = progress;
            this.windowProgress = windowProgress || {};
            this.returnTimeout = settlementTimeout;
            this.logger = logger;
        }

        private static function networkWait(normalMs:int):int
        {
            return IS_BR && normalMs < 900000 ? 900000 : normalMs;
        }

        public function get running():Boolean
        {
            return phase != null;
        }

        public function start():void
        {
            if (running || owner == null || !owner.stage)
            {
                return;
            }

            changePhase("waitingMap");
            timer = new Timer(POLL_INTERVAL);
            armDeadline(networkWait(NAVIGATION_TIMEOUT));
            timer.addEventListener(TimerEvent.TIMER, onTimer);
            try
            {
                var boxManager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
                var facade:Object = getDefinitionByName("com.tencent.morefun.framework.apf.core.facade.Facade");
                var appType:Class = getDefinitionByName("base.ApplicationData") as Class;
                var modelEventType:Class = getDefinitionByName("com.tencent.morefun.naruto.model.event.ModelEvent") as Class;
                boxEvents = boxManager.dispathcer as IEventDispatcher;
                commandEvents = facade.getInstance().commandManager as IEventDispatcher;
                application = appType.singleton;
                battleInfo = application.getModel(BATTLE_MODEL);
                battleEvents = battleInfo as IEventDispatcher;
                if (boxEvents == null || commandEvents == null || battleEvents == null || battleInfo == null)
                {
                    throw new Error("当前游戏页缺少日常任务所需的原生状态。");
                }
                if (battleInfo.isFighting)
                {
                    finish(DailyQueue.ABORT, "当前已有战斗，请回到可操作的游戏画面后再执行。");
                    return;
                }
                if (windowProgress.strongDone && windowProgress.strongTailDone)
                {
                    if (NativeFightResult.current(owner.stage) != null || topModalBox() != null ||
                        hasOpenStrongPanel() || onOwnerStage(windowProgress.strongClosingPanel))
                    {
                        finish(DailyQueue.ABORT, "请结束强者降临结算并关闭当前游戏弹窗后再执行。");
                        return;
                    }
                    if (!application.isFightLock && canWalkToDestination())
                    {
                        windowProgress.strongClosingPanel = null;
                        finish(DailyQueue.COMPLETE, "强者降临本窗口已完成 1/1。");
                        return;
                    }
                }
                report(windowProgress.strongDone ? "强者降临 1/1" : "强者降临 0/1");
                var modelDefs:Class = getDefinitionByName("def.ModelDef") as Class;
                var team:Object = facade.getInstance().model.retrieveModel(modelDefs.TEAM);
                if (team == null && !windowProgress.strongDone)
                {
                    throw new Error("当前游戏页无法读取队伍状态。");
                }
                if (!windowProgress.strongDone && team.isJoined)
                {
                    finish(DailyQueue.ABORT, "当前角色已加入队伍，请离队后再执行强者降临。");
                    return;
                }
                battleUpdateEvent = String(modelEventType.UPDATE);
                battleEvents.addEventListener(battleUpdateEvent, onBattleUpdate, false, int.MAX_VALUE);
                boxEvents.addEventListener("boxShow", onBoxShow, false, int.MIN_VALUE);
                boxEvents.addEventListener("boxShowed", onBoxShowed);
                boxEvents.addEventListener("boxHided", onBoxHided);
                commandEvents.addEventListener("commandRequest", onCommandRequest, false, int.MAX_VALUE);
                commandEvents.addEventListener("commandExecute", onCommandExecute, false, int.MAX_VALUE);
                commandEvents.addEventListener("commandLoadError", onCommandStopped);
                commandEvents.addEventListener("commandCancel", onCommandStopped);
                owner.addEventListener(Event.REMOVED_FROM_STAGE, onOwnerRemoved);
                timer.start();

                if (windowProgress.strongDone) resumeSettlement();
                else prepareEntry();
            }
            catch (error:Error)
            {
                if (running)
                {
                    finish(DailyQueue.ABORT, "无法打开强者降临原生入口。" + error.message);
                }
            }
        }

        private function prepareEntry():void
        {
            if (battleInfo.isFighting)
            {
                finish(DailyQueue.ABORT, "当前已有战斗，请回到可操作的游戏画面后再执行。");
                return;
            }
            if (application.isFightLock || !canWalkToDestination())
            {
                report("强者降临：等待回到地图");
                return;
            }
            if (hasUnknownTopModal())
            {
                report("强者降临：请先处理当前弹窗");
                return;
            }
            var manager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
            var existing:Object = findVisibleChallenge(manager);
            report("正在打开强者降临");
            if (isVisibleOnOwnerStage(existing))
            {
                challengeBox = existing;
                changePhase("challenge");
            }
            else
            {
                changePhase("entry");
                navigation = DailyActivity.route(ACTIVITY_ID);
                DailyActivity.call(navigation, onNavigationFinished);
            }
        }

        private function resumeSettlement():void
        {
            battleStarted = true;
            resultSeen = true;
            awardObserved = Boolean(windowProgress.strongAwardPanelSeen);
            scoreExpected = Boolean(windowProgress.strongScoreExpected);
            scoreObserved = Boolean(windowProgress.strongScorePanelSeen);
            tailComplete = Boolean(windowProgress.strongTailDone);
            changePhase("returning", "resume");
            armDeadline(networkWait(returnTimeout));
            report("强者降临：战斗已结算，等待退出/回图");

            var retained:Object = windowProgress.strongOpenPanel;
            if (onOwnerStage(retained))
            {
                var retainedClass:String = getQualifiedClassName(retained);
                if (retainedClass == AWARD_PANEL)
                {
                    awardBox = retained;
                    awardObserved = true;
                    pendingAward = false;
                }
                else if (retainedClass == SCORE_PANEL)
                {
                    scoreBox = retained;
                    scoreObserved = true;
                    scoreExpected = true;
                    pendingScore = false;
                }
            }
            else windowProgress.strongOpenPanel = null;

            var top:Object = topModalBox();
            var className:String = top != null && top !== UNREADABLE_MODAL ? getQualifiedClassName(top) : "";
            if (className == AWARD_PANEL)
            {
                pendingAward = true;
                acceptStrongBox(top);
                return;
            }
            if (className == SCORE_PANEL)
            {
                pendingScore = true;
                scoreExpected = true;
                acceptStrongBox(top);
                return;
            }
            if (NativeFightResult.current(owner.stage) != null) return;
            if (windowProgress.strongScoreRequested && !windowProgress.strongScorePanelSeen)
            {
                pendingScore = true;
                return;
            }
            if (windowProgress.strongAwardRequested && !windowProgress.strongAwardPanelSeen)
            {
                pendingAward = true;
                return;
            }
            var observedTailComplete:Boolean = Boolean(windowProgress.strongAwardPanelSeen) &&
                (!scoreExpected || Boolean(windowProgress.strongScorePanelSeen));
            if (observedTailComplete && top == null && !hasOpenStrongPanel() &&
                !onOwnerStage(windowProgress.strongClosingPanel) && !application.isFightLock && canWalkToDestination())
            {
                tailComplete = true;
                windowProgress.strongTailDone = true;
                finish(DailyQueue.COMPLETE, "强者降临结算已由玩家处理，角色已恢复可操作。");
                return;
            }
            blocked("tail", "强者降临：等待本场奖励尾部");
        }

        public function cancel():void
        {
            if (running)
            {
                if (battleStarted && owner.stage != null && NativeFightResult.current(owner.stage) != null)
                    windowProgress.strongDone = true;
                reset();
            }
        }

        private function onOwnerRemoved(event:Event):void
        {
            finish(DailyQueue.ABORT, "游戏画面已关闭，本轮日常任务已中止。");
        }

        private function onNavigationFinished(event:Event):void
        {
            if (logger != null) logger.event(event.type == "faild" ? "nav-fail" : "nav-reply");
            DailyActivity.removeListener(navigation, onNavigationFinished);
            navigation = null;
            if (!running)
            {
                return;
            }
            if (event.type == "faild")
            {
                finish(DailyQueue.ABORT, "游戏未能打开强者降临原生入口。");
                return;
            }
            if (phase == "entry")
            {
                changePhase("challenge");
                armDeadline(networkWait(NAVIGATION_TIMEOUT));
            }
            var manager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
            acceptChallengeBox(findVisibleChallenge(manager));
        }

        private function onBoxShow(event:Event):void
        {
            if (!running)
            {
                return;
            }
            var box:Object = Object(event).box;
            if (isStrongBox(box) || (box != null && box.modal && onOwnerStage(box))) noRewardWait.reset();
            if (isStrongBox(box))
            {
                acceptStrongBox(box);
            }
        }

        private function onBoxShowed(event:Event):void
        {
            if (!running)
            {
                return;
            }
            acceptStrongBox(Object(event).box);
        }

        private function onBoxHided(event:Event):void
        {
            var box:Object = Object(event).box;
            if (box === challengeBox)
            {
                challengeBox = null;
            }
            else if (box === awardBox)
            {
                closingAwardBox = awardBox;
                if (windowProgress.strongOpenPanel === awardBox) windowProgress.strongOpenPanel = null;
                awardBox = null;
            }
            else if (box === scoreBox)
            {
                closingScoreBox = scoreBox;
                if (windowProgress.strongOpenPanel === scoreBox) windowProgress.strongOpenPanel = null;
                scoreBox = null;
            }
        }

        private function acceptStrongBox(box:Object):void
        {
            if (!isStrongBox(box) || !isVisibleOnOwnerStage(box))
            {
                return;
            }
            var className:String = getQualifiedClassName(box);
            if (className == CHALLENGE_WINDOW)
            {
                acceptChallengeBox(box);
            }
            else if (battleStarted && pendingAward && className == AWARD_PANEL)
            {
                awardBox = box;
                pendingAward = false;
                awardCommand = null;
                awardObserved = true;
                windowProgress.strongTailPanelSeen = true;
                windowProgress.strongAwardPanelSeen = true;
                countBattle();
            }
            else if (battleStarted && pendingScore && className == SCORE_PANEL)
            {
                scoreBox = box;
                pendingScore = false;
                scoreCommand = null;
                scoreObserved = true;
                windowProgress.strongTailPanelSeen = true;
                windowProgress.strongScorePanelSeen = true;
                countBattle();
            }
        }

        private function acceptChallengeBox(box:Object):void
        {
            if (!running || !isVisibleOnOwnerStage(box))
            {
                return;
            }
            challengeBox = box;
            if (phase == "entry")
            {
                changePhase("challenge");
                armDeadline(networkWait(NAVIGATION_TIMEOUT));
            }
        }

        private function isStrongBox(box:Object):Boolean
        {
            if (box == null)
            {
                return false;
            }
            var className:String = getQualifiedClassName(box);
            return className == CHALLENGE_WINDOW || className == AWARD_PANEL || className == SCORE_PANEL;
        }

        private function onCommandRequest(event:Event):void
        {
            if (!running)
            {
                return;
            }
            var command:Object = Object(event).command;
            if (command == null)
            {
                return;
            }
            var className:String = getQualifiedClassName(command);
            if (className == BEFALL_QUERY_COMMAND && queryCommand == null &&
                (phase == "entry" || phase == "challenge"))
            {
                queryCommand = command;
                var commandEvent:Class = getDefinitionByName("com.tencent.morefun.framework.base.CommandEvent") as Class;
                queryFinishedEvent = String(commandEvent.FINISH);
                queryCommand.addEventListener(queryFinishedEvent, onBefallQueryFinished);
                return;
            }
            if (className == BEFALL_QUERY_COMMAND && queryCommand != null && command !== queryCommand)
            {
                finish(DailyQueue.ABORT, "强者降临重复查询，无法确认本次入口状态。");
                return;
            }
            if ((className == AWARD_OPEN_COMMAND || className == SCORE_OPEN_COMMAND) && battleStarted)
            {
                noRewardWait.reset();
                if (className == AWARD_OPEN_COMMAND)
                {
                    awardCommand = command;
                    pendingAward = true;
                    windowProgress.strongAwardRequested = true;
                    awardObserved = true;
                    var data:Object = "data" in command ? command.data : null;
                    var score:Object = data != null && "scoreInfo" in data ? data.scoreInfo : null;
                    scoreExpected = score != null && Boolean(score.hasTotalScore) && Number(score.totalScore) > 0;
                    windowProgress.strongScoreExpected = scoreExpected;
                }
                else
                {
                    scoreCommand = command;
                    pendingScore = true;
                    scoreExpected = true;
                    scoreObserved = true;
                    windowProgress.strongScoreExpected = true;
                    windowProgress.strongScoreRequested = true;
                }
                return;
            }
            if (!clickedStart || className != PVE_START_COMMAND)
            {
                return;
            }
            var fightType:Class = getDefinitionByName("serverProto.fight.FightStartType") as Class;
            if (int(command.type) != int(fightType.FIGHT_START_TYPE_BEFALL_DUNGEON))
            {
                finish(DailyQueue.ABORT, "开始挑战后出现了其他战斗请求，无法确认本场归属。");
                return;
            }
            if (startCommand != null && command !== startCommand)
            {
                finish(DailyQueue.ABORT, "强者降临出现重复战斗请求，已中止以避免多打一场。");
                return;
            }
            startCommand = command;
            changePhase("starting");
            armDeadline(networkWait(START_TIMEOUT));
        }

        private function onBefallQueryFinished(event:Event):void
        {
            if (!running || queryCommand == null)
            {
                return;
            }
            queryCommand.removeEventListener(queryFinishedEvent, onBefallQueryFinished);
            var query:Object = queryCommand;
            queryCommand = null;
            queryFinishedEvent = null;
            if (int(query.ecode) != 0 || query.dungeons == null)
            {
                finish(DailyQueue.ABORT, "强者降临状态查询失败，无法确认能否交接。");
                return;
            }
            // Query completion is a real response boundary. Give the following
            // panel/navigation step its own deadline in slow BR sessions.
            if (IS_BR) armDeadline(networkWait(NAVIGATION_TIMEOUT));
            if (query.dungeons.length == 0)
            {
                changePhase("unavailable");
                armDeadline(networkWait(NAVIGATION_TIMEOUT));
            }
        }

        private function onCommandExecute(event:Event):void
        {
            if (!running)
            {
                return;
            }
            var command:Object = Object(event).command;
            if (command === startCommand)
            {
                startExecuted = true;
                armDeadline(networkWait(START_TIMEOUT));
            }
        }

        private function onCommandStopped(event:Event):void
        {
            var command:Object = Object(event).command;
            if (!running)
            {
                return;
            }
            if (command === queryCommand)
            {
                removeQueryListener();
                finish(DailyQueue.ABORT, "强者降临状态查询被取消或加载失败。");
                return;
            }
            if (command === awardCommand || command === scoreCommand)
            {
                if (command === awardCommand)
                {
                    pendingAward = false;
                }
                if (command === scoreCommand)
                {
                    pendingScore = false;
                }
                finish(DailyQueue.ABORT, "强者降临奖励页面未能打开，无法确认角色可交接。");
                return;
            }
            if (command !== startCommand)
            {
                return;
            }
            finish(DailyQueue.ABORT,
                event.type == "commandCancel" ? "强者降临挑战已被游戏取消。" : "强者降临战斗资源加载失败。");
        }

        private function onBattleUpdate(event:Event):void
        {
            if (!running || battleInfo == null)
            {
                return;
            }
            var key:String = Object(event).key as String;
            var fightType:Class = getDefinitionByName("serverProto.fight.FightStartType") as Class;
            if (key == "start")
            {
                if (logger != null) logger.event("battle-start");
                if (startCommand == null || !startExecuted ||
                    int(battleInfo.type) != int(fightType.FIGHT_START_TYPE_BEFALL_DUNGEON))
                {
                    finish(DailyQueue.ABORT, "游戏战斗无法确认属于本次强者降临挑战。");
                    return;
                }
                battleStarted = true;
                resultSeen = false;
                windowProgress.strongTailDone = false;
                fightResultDeadlineRefreshed = false;
                changePhase("fighting");
                armDeadline(networkWait(FIGHT_TIMEOUT));
                report("强者降临：战斗中");
            }
            else if (key == "showResult" && battleStarted)
            {
                if (logger != null) logger.event("battle-result");
                if (int(battleInfo.type) != int(fightType.FIGHT_START_TYPE_BEFALL_DUNGEON))
                    finish(DailyQueue.ABORT, "战斗结果与强者降临不匹配。");
                else
                {
                    if (!resultSeen)
                    {
                        countBattle();
                        changePhase("returning");
                        armDeadline(networkWait(returnTimeout));
                        report("强者降临：战斗已结算，等待退出/回图");
                    }
                }
            }
        }

        private function changePhase(next:String, trigger:String = "state", reason:String = ""):void
        {
            var previous:String = phase;
            phase = next;
            if (logger != null && previous != next) logger.event(trigger, previous, next, reason);
        }

        private function armDeadline(limit:int):void
        {
            deadline.reset();
            deadline.delay = limit;
            deadline.start();
        }

        private function onTimer(event:TimerEvent):void
        {
            if (!running)
            {
                return;
            }
            if (owner == null || !owner.stage)
            {
                finish(DailyQueue.ABORT, "游戏画面已关闭，本轮日常任务已中止。");
                return;
            }
            if (deadline.currentCount != 0)
            {
                finish(DailyQueue.ABORT, timeoutMessage());
                return;
            }
            try
            {
                advance();
            }
            catch (error:Error)
            {
                if (running)
                {
                    finish(DailyQueue.ABORT, "强者降临状态无法确认。" + error.message);
                }
            }
        }

        private function advance():void
        {
            if (phase == "waitingMap")
            {
                prepareEntry();
            }
            else if (phase == "challenge")
            {
                startNativeChallenge();
            }
            else if (phase == "starting")
            {
                if (battleInfo.isFighting)
                {
                    verifyBattleStart();
                }
            }
            else if (phase == "fighting")
            {
                watchFightResult();
            }
            else if (phase == "returning")
            {
                settleResultAndRewards();
                if (running) confirmReturnedToGame();
            }
            else if (phase == "unavailable")
            {
                if (!battleInfo.isFighting && !application.isFightLock &&
                    canWalkToDestination() && !hasUnknownTopModal() && !hasOpenStrongPanel())
                {
                    finish(DailyQueue.BLOCKED, blockedReason == null ? "降临副本已关闭。" : blockedReason);
                }
            }
        }

        private function startNativeChallenge():void
        {
            if (battleInfo.isFighting)
            {
                finish(DailyQueue.ABORT, "当前已有战斗，强者降临本轮已中止。");
                return;
            }
            if (application.isFightLock)
            {
                report("强者降临：等待回到地图");
                return;
            }
            if (hasUnknownTopModal())
            {
                report("强者降临：请先处理当前弹窗");
                return;
            }
            if (!isVisibleOnOwnerStage(challengeBox))
            {
                var manager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
                acceptChallengeBox(findVisibleChallenge(manager));
                if (!isVisibleOnOwnerStage(challengeBox))
                {
                    report("正在打开强者降临：等待挑战面板");
                    return;
                }
            }
            var content:DisplayObjectContainer = challengeBox.content as DisplayObjectContainer;
            if (content == null || getQualifiedClassName(content) != "ui.plugin.befallDungeon::BefallDungeonWindowUI2")
            {
                return;
            }
            var button:InteractiveObject = content["startBtn"] as InteractiveObject;
            if (!isEnabledVisible(button))
            {
                if (closeForLockedDifficulty(challengeBox, content, button)) return;
                report("强者降临：等待开始按钮就绪");
                return;
            }
            var facade:Object = getDefinitionByName("com.tencent.morefun.framework.apf.core.facade.Facade");
            var modelDefs:Class = getDefinitionByName("def.ModelDef") as Class;
            var team:Object = facade.getInstance().model.retrieveModel(modelDefs.TEAM);
            if (team == null || team.isJoined)
            {
                finish(DailyQueue.ABORT, "开始挑战前队伍状态发生变化，已中止以避免整队参战。");
                return;
            }
            var topModal:Object = topModalBox();
            if (hasUnknownTopModal() || (topModal != null && topModal !== challengeBox))
            {
                report("强者降临：请先处理当前弹窗");
                return;
            }
            clickedStart = true;
            report("强者降临：已点开始，等待进入战斗");
            changePhase("starting");
            armDeadline(networkWait(START_TIMEOUT));
            // A previously opened challenge can expire before its start button is clicked.
            // Only accept the game's own closure tip produced synchronously by this click.
            var layerType:Class = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.layer.LayerManager") as Class;
            var tipsLayer:DisplayObjectContainer = layerType.singleton.findLayerByName("GameTip") as DisplayObjectContainer;
            var closedTip:Boolean = false;
            var observeTip:Function = function(event:Event):void
            {
                var tip:Sprite = event.target as Sprite;
                if (!tip || getQualifiedClassName(tip) != "com.tencent.morefun.naruto.util::GameTipAnim" || !tip.numChildren) return;
                var body:Sprite = tip.getChildAt(0) as Sprite;
                var label:TextField = body && body.numChildren ? body.getChildAt(0) as TextField : null;
                if (label && (label.text == "降临副本已关闭" ||
                    (IS_BR && label.text == "A Fase de Chegada encerrou-se"))) closedTip = true;
            };
            if (tipsLayer) tipsLayer.addEventListener(Event.ADDED, observeTip);
            try
            {
                button.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false));
            }
            finally
            {
                if (tipsLayer) tipsLayer.removeEventListener(Event.ADDED, observeTip);
            }
            if (closedTip && running && !startCommand && !battleInfo.isFighting)
                closeBlockedChallenge(challengeBox, content, "降临副本已关闭。");
        }

        private function verifyBattleStart():void
        {
            var fightType:Class = getDefinitionByName("serverProto.fight.FightStartType") as Class;
            if (startCommand == null || !startExecuted ||
                int(battleInfo.type) != int(fightType.FIGHT_START_TYPE_BEFALL_DUNGEON))
            {
                finish(DailyQueue.ABORT, "当前战斗无法确认属于本次强者降临挑战。");
                return;
            }
            if (!battleStarted)
            {
                battleStarted = true;
                windowProgress.strongTailDone = false;
                changePhase("fighting");
                armDeadline(networkWait(FIGHT_TIMEOUT));
                report("强者降临：战斗中");
            }
        }

        private function settleResultAndRewards():void
        {
            closeGenericResult();
            if (!battleInfo.isFighting && awardBox == null && scoreBox == null)
                acceptStrongBox(topModalBox());
            closeRewardPanels();
            if (closingAwardBox != null && !onOwnerStage(closingAwardBox)) closingAwardBox = null;
            if (closingScoreBox != null && !onOwnerStage(closingScoreBox)) closingScoreBox = null;
            if (awardObserved && !pendingAward && awardBox == null && closingAwardBox == null &&
                (!scoreExpected || (scoreObserved && !pendingScore && scoreBox == null && closingScoreBox == null)))
            {
                tailComplete = true;
                windowProgress.strongTailDone = true;
            }
        }

        private function watchFightResult():void
        {
            // Strong Coming can open its own reward page without showing the generic fight result.
            if (!battleInfo.isFighting && awardBox == null && scoreBox == null)
                acceptStrongBox(topModalBox());
            if (isVisibleOnOwnerStage(awardBox) || isVisibleOnOwnerStage(scoreBox))
            {
                countBattle();
                waitForReturn();
                return;
            }

            var result:Object = NativeFightResult.current(owner.stage);
            if (result == null)
            {
                if (resultSeen && !battleInfo.isFighting) waitForReturn();
                return;
            }
            countBattle();
            waitForReturn();
            closeGenericResult();
        }

        private function closeGenericResult():void
        {
            var result:Object = NativeFightResult.current(owner.stage);
            if (result == null)
            {
                resultInstance = null;
                clickedResultExit = false;
                return;
            }
            var stableInstance:Object = "ui" in result && result.ui != null ? result.ui : result;
            if (stableInstance !== resultInstance)
            {
                resultInstance = stableInstance;
                clickedResultExit = false;
            }
            if (clickedResultExit || hasUnknownTopModal()) return;
            var exitButton:InteractiveObject = NativeFightResult.exitButton(result);
            if (exitButton == null) return;
            clickedResultExit = true;
            exitButton.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false));
        }

        private function countBattle():void
        {
            if (resultSeen) return;
            resultSeen = true;
            windowProgress.strongDone = true;
            report("强者降临 1/1");
        }

        private function waitForReturn():void
        {
            changePhase("returning");
            armDeadline(networkWait(returnTimeout));
            report("强者降临：战斗已结算，等待退出/回图");
        }

        private function closeRewardPanels():void
        {
            if (hasUnknownTopModal()) return;
            if (isVisibleOnOwnerStage(awardBox) && !clickedAward)
            {
                if (topModalBox() === awardBox)
                {
                    var awardContent:DisplayObjectContainer = awardBox.content as DisplayObjectContainer;
                    var awardBody:DisplayObjectContainer = awardContent != null ?
                        awardContent["content_mc"] as DisplayObjectContainer : null;
                    var awardButton:InteractiveObject = awardBody != null ?
                        awardBody["ok_btn"] as InteractiveObject : null;
                    if (isEnabledVisible(awardButton))
                    {
                        clickedAward = true;
                        awardButton.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false));
                        return;
                    }
                }
            }
            if (isVisibleOnOwnerStage(scoreBox) && !clickedScore)
            {
                if (topModalBox() !== scoreBox) return;
                var scoreContent:DisplayObjectContainer = scoreBox.content as DisplayObjectContainer;
                var scoreBody:DisplayObjectContainer = scoreContent != null ?
                    scoreContent["content_mc"] as DisplayObjectContainer : null;
                var scoreButton:InteractiveObject = scoreBody != null ?
                    scoreBody["ok_btn"] as InteractiveObject : null;
                if (isEnabledVisible(scoreButton))
                {
                    clickedScore = true;
                    scoreButton.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false));
                }
            }
        }

        private function confirmReturnedToGame():void
        {
            if (!resultSeen) { blocked("result", "强者降临：等待本场结算证据"); return; }
            if (battleInfo.isFighting) { blocked("battle", "强者降临：战斗已结算，等待战斗退出"); return; }
            if (NativeFightResult.current(owner.stage) != null) { blocked("result-ui", "强者降临：等待战果界面退场"); return; }
            if (application.isFightLock) { blocked("fight-lock", "强者降临：等待操作锁释放"); return; }
            if (pendingAward) { blocked("award-request", "强者降临：等待奖励页面打开"); return; }
            if (pendingScore) { blocked("score-request", "强者降临：等待积分页面打开"); return; }
            if (hasUnknownTopModal()) { blocked("unknown-modal", "强者降临：请先处理当前弹窗"); return; }
            if (hasOpenStrongPanel()) { blocked("strong-panel", "强者降临：等待奖励/积分界面退场"); return; }
            if (!canWalkToDestination()) { blocked("walk", "强者降临：等待角色恢复可操作"); return; }
            if (!tailComplete)
            {
                // CN permits a no-reward battle after ten continuously operable real seconds.
                // Once any reward command/panel is known, only its native tail can complete it.
                if (awardObserved || scoreObserved || scoreExpected ||
                    windowProgress.strongAwardRequested || windowProgress.strongScoreRequested)
                {
                    blocked("tail", "强者降临：等待本场奖励尾部");
                    return;
                }
                if (!noRewardWait.running && noRewardWait.currentCount == 0)
                {
                    noRewardWait.start();
                    // A late return to the map still gets a full observation window.
                    armDeadline(Math.max(returnTimeout, NO_REWARD_WAIT + POLL_INTERVAL * 2));
                }
                if (noRewardWait.currentCount == 0)
                {
                    blocked("no-reward", "强者降临：等待奖励页面（最多 10 秒）");
                    return;
                }
                windowProgress.strongTailDone = true;
                if (logger != null) logger.event("no-reward", phase, "done");
                finish(DailyQueue.COMPLETE, "强者降临本次挑战已完成，10 秒内未出现奖励页面。");
                return;
            }
            lastBlockReason = null;
            finish(DailyQueue.COMPLETE, "强者降临本次挑战已完成，角色已恢复可操作。");
        }

        private function blocked(reason:String, message:String):void
        {
            if (reason != "no-reward") noRewardWait.reset();
            if (reason != lastBlockReason)
            {
                lastBlockReason = reason;
                if (logger != null) logger.event("blocked", phase, phase, reason);
            }
            report(message);
        }

        private function canWalkToDestination():Boolean
        {
            var appType:Class = getDefinitionByName("base.ApplicationData") as Class;
            var stateType:Class = getDefinitionByName("user.def.UserStateDef") as Class;
            var self:Object = appType.singleton.selfInfo;
            return self != null && self.state != null &&
                Boolean(self.state.getFlagByName(String(stateType.ACTION_CAN_WALK_TO_DEST)));
        }

        private function timeoutMessage():String
        {
            if (phase == "waitingMap" || phase == "entry" || phase == "challenge")
            {
                if (lastReport != null && lastReport.indexOf("当前弹窗") >= 0)
                    return "强者降临被当前弹窗遮挡，等待处理超时，已中止本轮。";
                if (phase == "waitingMap" || application.isFightLock || !canWalkToDestination())
                    return "强者降临等待回到可操作地图超时，已中止本轮。";
                if (isVisibleOnOwnerStage(challengeBox))
                    return "强者降临等待原生开始按钮就绪超时，已中止本轮。";
                return "等待强者降临原生入口或挑战面板超时，已中止本轮。";
            }
            if (phase == "starting")
            {
                return "等待强者降临战斗开始超时，无法确认本场已启动。";
            }
            if (phase == "fighting")
            {
                return "等待强者降临胜负结算超时，已中止本轮。";
            }
            if (phase == "unavailable")
            {
                return "等待游戏确认角色可操作状态超时，无法安全交接。";
            }
            if (resultSeen && !awardObserved)
                return "强者降临已结算，但未收到本场奖励尾部，已停止等待；请处理结算后再继续。";
            return "等待强者降临结算关闭及角色恢复可操作超时，已中止本轮。";
        }

        private function report(message:String):void
        {
            if (message == lastReport) return;
            lastReport = message;
            if (onProgress != null)
            {
                onProgress(message);
            }
        }

        private function finish(status:String, message:String):void
        {
            if (!running)
            {
                return;
            }
            var callback:Function = onFinished;
            reset();
            if (callback != null)
            {
                callback(status, message);
            }
        }

        private function reset():void
        {
            if (windowProgress.strongDone)
            {
                if (onOwnerStage(closingScoreBox)) windowProgress.strongClosingPanel = closingScoreBox;
                else if (onOwnerStage(closingAwardBox)) windowProgress.strongClosingPanel = closingAwardBox;
                else if (onOwnerStage(scoreBox))
                {
                    if (clickedScore) windowProgress.strongClosingPanel = scoreBox;
                    else windowProgress.strongOpenPanel = scoreBox;
                }
                else if (onOwnerStage(awardBox))
                {
                    if (clickedAward) windowProgress.strongClosingPanel = awardBox;
                    else windowProgress.strongOpenPanel = awardBox;
                }
            }
            noRewardWait.reset();
            deadline.stop();
            if (timer != null)
            {
                timer.stop();
                timer.removeEventListener(TimerEvent.TIMER, onTimer);
                timer = null;
            }
            if (owner != null)
            {
                owner.removeEventListener(Event.REMOVED_FROM_STAGE, onOwnerRemoved);
            }
            DailyActivity.removeListener(navigation, onNavigationFinished);
            removeQueryListener();
            if (boxEvents != null)
            {
                boxEvents.removeEventListener("boxShow", onBoxShow);
                boxEvents.removeEventListener("boxShowed", onBoxShowed);
                boxEvents.removeEventListener("boxHided", onBoxHided);
            }
            if (commandEvents != null)
            {
                commandEvents.removeEventListener("commandRequest", onCommandRequest);
                commandEvents.removeEventListener("commandExecute", onCommandExecute);
                commandEvents.removeEventListener("commandLoadError", onCommandStopped);
                commandEvents.removeEventListener("commandCancel", onCommandStopped);
            }
            if (battleEvents != null && battleUpdateEvent != null)
            {
                battleEvents.removeEventListener(battleUpdateEvent, onBattleUpdate);
            }
            changePhase(null, "finish");
            boxEvents = null;
            commandEvents = null;
            battleEvents = null;
            battleUpdateEvent = null;
            battleInfo = null;
            application = null;
            navigation = null;
            challengeBox = null;
            awardBox = null;
            scoreBox = null;
            resultInstance = null;
            clickedResultExit = false;
            closingAwardBox = null;
            closingScoreBox = null;
            startCommand = null;
            awardCommand = null;
            scoreCommand = null;
            pendingAward = false;
            pendingScore = false;
        }

        private function removeQueryListener():void
        {
            if (queryCommand != null && queryFinishedEvent != null)
            {
                queryCommand.removeEventListener(queryFinishedEvent, onBefallQueryFinished);
            }
            queryCommand = null;
            queryFinishedEvent = null;
        }

        private function findVisibleChallenge(manager:Object):Object
        {
            if (manager == null || !(manager.showingList is Array)) return null;
            for each (var box:Object in manager.showingList)
            {
                if (getQualifiedClassName(box) == CHALLENGE_WINDOW && isVisibleOnOwnerStage(box))
                {
                    return box;
                }
            }
            return null;
        }

        private function hasUnknownTopModal():Boolean
        {
            var top:Object = topModalBox();
            return top === UNREADABLE_MODAL || (top != null && !isStrongBox(top));
        }

        private function topModalBox():Object
        {
            var manager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
            if (manager == null || !(manager.showingList is Array)) return UNREADABLE_MODAL;
            var showing:Array = manager.showingList as Array;
            for (var i:int = showing.length - 1; i >= 0; i--)
            {
                var box:Object = showing[i];
                if (box != null && box.modal && box.isShow && box.stage === owner.stage) return box;
            }
            return null;
        }

        private function hasOpenStrongPanel():Boolean
        {
            // BoxManager removes a closing panel from showingList before its exit tween ends.
            // Keep waiting on the observed instance until it leaves the stage or reports boxHided.
            if (onOwnerStage(challengeBox) || onOwnerStage(awardBox) || onOwnerStage(scoreBox) ||
                onOwnerStage(closingAwardBox) || onOwnerStage(closingScoreBox) ||
                onOwnerStage(windowProgress.strongClosingPanel) ||
                onOwnerStage(windowProgress.strongOpenPanel)) return true;
            if (windowProgress.strongClosingPanel != null) windowProgress.strongClosingPanel = null;
            if (windowProgress.strongOpenPanel != null) windowProgress.strongOpenPanel = null;
            var manager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
            if (manager == null || !(manager.showingList is Array)) return true;
            for each (var box:Object in manager.showingList)
            {
                if (isStrongBox(box) && box.modal && box.stage === owner.stage && (box.isShow || box.isShowing))
                {
                    return true;
                }
            }
            return false;
        }

        private function closeForLockedDifficulty(box:Object, content:DisplayObjectContainer,
                                                  startButton:InteractiveObject):Boolean
        {
            var tipsType:Class = getDefinitionByName(
                "com.tencent.morefun.naruto.plugin.ui.tips.TipsManager") as Class;
            var tip:Object = tipsType.singleton.getTipsData(startButton);
            var reason:String = tip == null ? "" : String(tip);
            if (reason.search(/^该难度[0-9]+级后开启$/) != 0)
            {
                return false;
            }
            return closeBlockedChallenge(box, content, reason);
        }

        private function closeBlockedChallenge(box:Object, content:DisplayObjectContainer, reason:String):Boolean
        {
            var closeButton:InteractiveObject = content["closeBtn"] as InteractiveObject;
            if (!isEnabledVisible(closeButton) || hasUnknownTopModal() ||
                (topModalBox() != null && topModalBox() !== box))
            {
                return false;
            }
            blockedReason = reason;
            challengeBox = box;
            changePhase("unavailable");
            armDeadline(networkWait(NAVIGATION_TIMEOUT));
            closeButton.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false));
            return true;
        }

        private static function isEnabledVisible(button:InteractiveObject):Boolean
        {
            return button != null && button.stage != null && button.visible && button.mouseEnabled &&
                (!("enabled" in button) || Boolean(Object(button).enabled));
        }

        private function isVisibleOnOwnerStage(box:Object):Boolean
        {
            return onOwnerStage(box) && box.isShow && box.isShowing;
        }

        private function onOwnerStage(box:Object):Boolean
        {
            return box != null && owner.stage != null && box.stage === owner.stage;
        }

    }
}
