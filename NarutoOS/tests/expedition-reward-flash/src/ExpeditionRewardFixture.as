package
{
    import base.ApplicationData;
    import com.tencent.morefun.naruto.plugin.crew.module.bag.gift.CommGiftView;
    import com.tencent.morefun.naruto.plugin.expeditionary.newExpedition.cmd.RequestDataCommand;
    import com.tencent.morefun.naruto.plugin.expeditionary.newExpedition.model.ExpeditionModel;
    import com.tencent.morefun.naruto.plugin.expeditionary.newExpedition.view.ExpeditionaryMainView;
    import com.tencent.morefun.naruto.plugin.RSModel.modules.popup.system.TextBox;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import crew.cmd.OpenCommGiftCommand;
    import flash.display.Sprite;
    import flash.events.UncaughtErrorEvent;
    import flash.external.ExternalInterface;
    import flash.geom.Point;
    import flash.utils.setTimeout;
    import fixture.FollowupTask;
    import narutoos.daily.DailyQueue;
    import narutoos.daily.DailyRegionFixture;
    import narutoos.daily.ExpeditionRun;
    import narutoos.daily.IDailyTask;
    import ui.command.ShowTextBoxCommand;

    public final class ExpeditionRewardFixture extends Sprite
    {
        private static const CN_CLAIM_TEXT:String = "领取奖励后将无法更改演习难度，是否确认领取？";
        private static const BR_CLAIM_TEXT:String = "Caso você retire os prêmios não poderá alterar a dificuldade, deseja retirar?";
        private static const ITEM_ID:int = 10010;
        private static const FRAME_WINDOW:int = 220;
        private static const CASES:Array = [
            "BR claim confirms its native reward once and waits for both windows to leave",
            "BR claim waits for delayed gift execution and a visible confirmation",
            "BR never confirms an unrelated window of the same class",
            "BR canceled claim leaves the late window untouched and the queue stopped",
            "BR native confirmation emits the claim after its closing animation",
            "BR claim with no award popup leaves after the receipt",
            "BR a failed claim can be retried on the same map",
            "BR a separate claim on the same map keeps its reward window untouched",
            "CN keeps the native claim confirmation and map exit"
        ];

        private var queue:DailyQueue;
        private var model:ExpeditionModel;
        private var map:ExpeditionaryMainView;
        private var claimCommand:RequestDataCommand;
        private var openGift:OpenCommGiftCommand;
        private var gift:CommGiftView;
        private var prompt:TextBox;
        private var status:String;
        private var message:String;
        private var followups:int;
        private var passes:Array = [];
        private var failures:Array = [];
        private var scenario:int;
        private var steps:Array;

        public function ExpeditionRewardFixture()
        {
            ExternalInterface.addCallback("run", run);
            loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR, uncaught);
        }

        private function run():String
        {
            scenario = 0;
            nextScenario();
            return "started";
        }

        private function uncaught(event:UncaughtErrorEvent):void
        {
            event.preventDefault();
            var error:Error = event.error as Error;
            var stack:String = error != null ? error.getStackTrace() : null;
            failures.push(CASES[scenario] + " uncaught: " + (stack || String(event.error)));
            report();
        }

        private function nextScenario():void
        {
            if (queue != null) queue.cancel();
            if (BoxManager.layer != null) removeChild(BoxManager.layer);
            if (scenario >= CASES.length)
            {
                report();
                return;
            }
            var brazil:Boolean = scenario != 8;
            reset(brazil, scenario == 4 || !brazil);
            steps = scenarioSteps();
            queue.start(["expedition", "followup"]);
            setTimeout(nextStep, FRAME_WINDOW);
        }

        private function nextStep():void
        {
            try
            {
                var action:Function = steps.shift();
                action();
            }
            catch (error:Error)
            {
                failures.push(CASES[scenario] + ": " + error.message +
                    " (expedition=" + status + ", message=" + message + ")");
                scenario++;
                nextScenario();
                return;
            }
            if (steps.length != 0)
            {
                setTimeout(nextStep, FRAME_WINDOW);
                return;
            }
            passes.push(CASES[scenario++]);
            nextScenario();
        }

        private function scenarioSteps():Array
        {
            if (scenario == 0)
                return [function():void { expectClaim(); receiveClaim(false); },
                    expectSingleConfirm, expectSingleConfirm, detachGift, expectExit, detachMap, expectHandoff];
            if (scenario == 1)
                return [function():void { expectClaim(); receiveClaim(true); }, expectWaiting,
                    function():void { showGift(false); }, expectHiddenConfirm,
                    function():void { gift.closeButton.visible = true; }, expectSingleConfirm,
                    detachGift, expectExit, detachMap, expectHandoff];
            if (scenario == 2)
                return [function():void { expectClaim(); receiveClaim(true); }, showForeignGift, function():void
                    {
                        check(gift.confirms == 0 && gift.stage != null && followups == 0 &&
                            status == DailyQueue.ABORT && map.exits == 0,
                            "foreign reward was used or did not interrupt the queue");
                    }];
            if (scenario == 3)
                return [function():void { expectClaim(); receiveClaim(true); }, function():void { queue.cancel(); },
                    function():void { showGift(true); },
                    function():void
                    {
                        check(gift.confirms == 0 && gift.stage != null && followups == 0 &&
                            status == null && map.exits == 0, "canceled run acted on a late reward");
                    }];
            if (scenario == 4)
                return [expectPrompt, completePrompt, function():void { expectClaim(); receiveClaim(false); },
                    expectSingleConfirm, detachGift, expectExit, detachMap, expectHandoff];
            if (scenario == 5)
                return [function():void { expectClaim(); receiveClaim(false, false); },
                    expectExit, detachMap, expectHandoff];
            if (scenario == 6)
                return [function():void { expectClaim(); claimCommand.faild(); }, retryClaim, receiveRetry,
                    expectSingleConfirm, detachGift, expectExit, detachMap, expectHandoff];
            if (scenario == 7)
                return [expectClaim, nativeSeparateClaim, function():void
                    {
                        check(gift.confirms == 0 && gift.stage != null && followups == 0 &&
                            status == DailyQueue.ABORT && map.exits == 0,
                            "the reward from a separate claim was used or the queue advanced");
                    }];
            return [expectPrompt, completePrompt, function():void { expectClaim(); receiveClaim(false, false); },
                expectExit, detachMap, expectHandoff];
        }

        private function reset(brazil:Boolean, showPrompt:Boolean):void
        {
            DailyRegionFixture.setBR(brazil);
            ApplicationData.singleton.selfInfo = {level:80, teamId:""};
            BoxManager.layer = new Sprite();
            BoxManager.showingList.length = 0;
            addChild(BoxManager.layer);
            model = ExpeditionModel.getIns();
            model.to = new Point(120, 162);
            model.expeditionInfo = {score:100, maxScore:100, remainResetCount:0,
                stageInfoAry:[], boxDataAry:[{id:1, state:1, rewardAry:[]}],
                carryNinjaCount:4, hasDeadNinjaCount:0};
            claimCommand = null;
            openGift = null;
            gift = null;
            prompt = null;
            status = null;
            message = null;
            followups = 0;
            var text:String = brazil ? BR_CLAIM_TEXT : CN_CLAIM_TEXT;
            var claim:Function = requestClaim;
            if (showPrompt) claim = function():void { claimWithPrompt(text); };
            map = new ExpeditionaryMainView(brazil, claim);
            BoxManager.show(map);
            queue = new DailyQueue(createTask, ignoreMessage, ignoreMessage);
        }

        private function createTask(id:String, done:Function, progress:Function, hasNext:Boolean):IDailyTask
        {
            if (id == "expedition")
                return new ExpeditionRun(this, function(code:String, text:String):void
                {
                    status = code;
                    message = text;
                    done(code, text);
                });
            return new FollowupTask(function():void
            {
                followups++;
                done(DailyQueue.COMPLETE, "follow-up completed");
            });
        }

        private function claimWithPrompt(text:String):void
        {
            var command:ShowTextBoxCommand = new ShowTextBoxCommand(text);
            command.publish("commandRequest");
            command.publish("commandExecute");
            prompt = new TextBox(text, requestClaim);
            BoxManager.show(prompt);
            command.loadingEnd();
        }

        private function completePrompt():void
        {
            check(prompt != null && prompt.confirms == 1 && claimCommand == null && prompt.stage != null,
                "native confirmation did not wait for the closing animation (confirms=" +
                (prompt == null ? "missing" : prompt.confirms) + ", issued=" + (claimCommand != null) + ")");
            prompt.completeClose();
        }

        private function expectPrompt():void
        {
            check(map.claims == 1 && prompt != null && claimCommand == null && status == null,
                "the claim prompt did not open before submitting its request (clicks=" + map.claims + ")");
        }

        private function requestClaim():void
        {
            claimCommand = new RequestDataCommand(4);
            claimCommand.isAkey = true;
            claimCommand.call();
        }

        private function receiveClaim(deferGift:Boolean, giftExpected:Boolean = true):void
        {
            model.updateReward();
            if (giftExpected)
            {
                model.expeditionInfo.boxDataAry[0].rewardAry = [{id:ITEM_ID, num:2}];
                openGift = new OpenCommGiftCommand([{id:ITEM_ID, num:2}], model.to);
                openGift.publish("commandRequest");
                if (!deferGift) showGift(true);
            }
            model.publishRewardUpdate();
            claimCommand.finish();
        }

        private function showGift(buttonVisible:Boolean):void
        {
            openGift.publish("commandExecute");
            gift = new CommGiftView(buttonVisible);
            BoxManager.show(gift);
            openGift.loadingEnd();
        }

        private function showForeignGift():void
        {
            // An unrelated module can have the same item and destination coordinates.
            openGift = new OpenCommGiftCommand([{id:ITEM_ID, num:2}], model.to.clone());
            openGift.publish("commandRequest");
            showGift(true);
        }

        private function retryClaim():void
        {
            check(status == DailyQueue.ABORT && followups == 0 && map.exits == 0 && map.stage != null,
                "the failed claim did not stop on the open map");
            status = null;
            message = null;
            queue.start(["expedition", "followup"]);
        }

        private function receiveRetry():void
        {
            check(map.claims == 2 && status == null, "the failed claim prevented a retry on the same map");
            receiveClaim(false);
        }

        private function nativeSeparateClaim():void
        {
            var other:RequestDataCommand = new RequestDataCommand(4);
            other.boxid = 2;
            other.call();
            openGift = new OpenCommGiftCommand([{id:ITEM_ID, num:2}], model.to);
            openGift.publish("commandRequest");
            showGift(true);
            other.finish();
        }

        private function expectClaim():void
        {
            check(map.claims == 1 && claimCommand != null && status == null,
                "the real runner did not issue exactly one one-key claim");
        }

        private function expectWaiting():void
        {
            check(map.claims == (scenario == 6 ? 2 : 1) && map.exits == 0 && status == null && followups == 0,
                "the run exited or issued a second claim before its reward left the stage");
        }

        private function expectHiddenConfirm():void
        {
            expectWaiting();
            check(gift.confirms == 0, "the reward was confirmed with an invisible button");
        }

        private function expectSingleConfirm():void
        {
            expectWaiting();
            check(gift.confirms == 1 && gift.stage != null, "the reward window was not confirmed exactly once");
        }

        private function detachGift():void { BoxManager.detach(gift); }

        private function expectExit():void
        {
            check(map.exits == 1 && map.stage != null && status == null && followups == 0,
                "the queue advanced before the expedition map had detached");
        }

        private function detachMap():void { BoxManager.detach(map); }

        private function expectHandoff():void
        {
            check(status == DailyQueue.COMPLETE && followups == 1 && !queue.running,
                "the queue did not hand off exactly once after the map detached");
        }

        private function ignoreMessage(text:String):void {}

        private function check(condition:Boolean, reason:String):void
        {
            if (!condition) throw new Error(reason);
        }

        private function report():void
        {
            ExternalInterface.call("expeditionRewardResult", JSON.stringify({passes:passes, failures:failures}));
        }
    }

}
