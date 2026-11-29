package
{
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.utils.setTimeout;
    import flash.external.ExternalInterface;
    import narutoos.daily.EscortTransit;
    import narutoos.daily.EscortRewardPopup;
    import narutoos.daily.EscortDeliveryNpc;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import com.tencent.morefun.naruto.plugin.RSModel.modules.popup.system.ItemIconBox;
    import com.tencent.morefun.naruto.plugin.npc.views.TaskNpcDialog;
    import fixture.ModalCover;
    import fixture.EscortRewardEvidence;
    import fixture.NativeRuntime;
    import base.ApplicationData;
    import task.commands.HrefEventCommand;

    public final class EscortTransitFixture extends Sprite
    {
        private var adapter:EscortTransit;
        private var owner:Sprite;

        public function EscortTransitFixture()
        {
            addEventListener(Event.ADDED_TO_STAGE, start);
        }

        private function start(event:Event):void
        {
            removeEventListener(Event.ADDED_TO_STAGE, start);
            try
            {
                owner = new Sprite();
                addChild(owner);
                NativeRuntime.reset();
                testEscortRewardPopup(owner);
                testLocalizedDeliveryButton();
                adapter = new EscortTransit(owner);

                var unloaded:Object = adapter.read();
                assert(unloaded.kind == "unknown", "task data not loaded is " + unloaded.kind + " " + unloaded.reason);
                NativeRuntime.task.responded = true;
                var empty:Object = adapter.read();
                assert(empty.kind == "none", "loaded empty task list is " + empty.kind + " " + empty.reason);

                NativeRuntime.receive(41, 5, 1);
                NativeRuntime.player.selfPlayer.endPoint = {x:500, y:500};
                var active:Object = adapter.read();
                assert(active.kind == "active" && active.id == 41 && active.hard == 5, "locks the received SS task: " + active.kind + "/" + active.id + "/" + active.hard + " " + active.reason);
                assert(!adapter.advance(42), "does not touch a different task id");
                assert(!adapter.advance(41), "does not navigate while native movement is active");
                ApplicationData.singleton.isFightLock = true;
                assert(!adapter.advance(41, true), "does not start native route while scene handoff is locked");
                ApplicationData.singleton.isFightLock = false;

                NativeRuntime.battle.isFighting = true;
                NativeRuntime.battle.type = 29;
                NativeRuntime.battle.isWin = false;
                NativeRuntime.battle.dispatch("start");
                assert(!adapter.advance(41, true), "does not navigate during battle even for new task");
                NativeRuntime.battle.isFighting = false;
                NativeRuntime.battle.dispatch("end");
                NativeRuntime.player.selfPlayer.endPoint = {x:NativeRuntime.player.selfPlayer.x, y:NativeRuntime.player.selfPlayer.y};
            NativeRuntime.task.isEscorting = false;
                setTimeout(function():void {
                    try
                    {
                        assert(!adapter.read().stopped && !adapter.advance(41),
                            "a short real-time pause is not enough to resume the route, even under game speed scaling");
                        setTimeout(continueAfterStopped, 1450);
                    }
                    catch (error:Error) { report("FAIL early resume " + error.message); }
                }, 500);
            }
            catch (error:Error) { report("FAIL start " + error.message + " " + error.getStackTrace()); }
        }

        private function continueAfterStopped():void
        {
            try
            {
                assert(adapter.read().stopped, "recognizes stable stopped position");
                assert(adapter.advance(41), "replays the native href after battle and stop even if local escort timer expired");
                assert(HrefEventCommand.calls.length == 1 && HrefEventCommand.calls[0] == "goto,12,99", "uses the original task route");
                assert(!adapter.advance(41), "does not repeat the same continuation at one position");

                NativeRuntime.battle.isFighting = true;
                NativeRuntime.battle.type = 29;
                NativeRuntime.battle.isWatch = true;
                NativeRuntime.battle.dispatch("start");
                NativeRuntime.battle.isFighting = false;
                NativeRuntime.battle.isWatch = false;
                NativeRuntime.battle.dispatch("end");
                assert(!adapter.read().postBattle && !adapter.advance(41), "does not continue after spectator battle");

                NativeRuntime.battle.isFighting = true;
                NativeRuntime.battle.type = 29;
                NativeRuntime.battle.dispatch("start");
                NativeRuntime.battle.isFighting = false;
                NativeRuntime.battle.dispatch("fail");
                assert(!adapter.read().postBattle && !adapter.advance(41), "does not continue after a failed battle transition");

                NativeRuntime.receive(52, 5, 2);
                adapter.cancel();
                adapter = new EscortTransit(owner);
                adapter.read();
                assert(adapter.read().kind == "settling", "commit-eligible order waits for native settlement");
                assert(adapter.advance(52), "opens the native commit panel for this task");
                assert(NativeRuntime.openCommitIds.length == 1 && NativeRuntime.openCommitIds[0] == 52, "opens only the matching id");

                var panel:Object = NativeRuntime.showCommit(owner, 52, 2);
                assert(adapter.advance(52), "clicks the native completion button once");
                assert(panel.clicked == 1, "uses the native submit button once");
                assert(!adapter.advance(52), "does not double-submit while waiting for model receipt");
                NativeRuntime.complete(52);
                assert(adapter.read().kind == "ended" && adapter.read().outcome == "completed", "waits for the native commit receipt");

                adapter.cancel();
                adapter = new EscortTransit(owner);
                NativeRuntime.receive(63, 5, 1);
                adapter.read();
                NativeRuntime.remove(63);
                var removed:Object = adapter.read();
                assert(removed.kind == "ended" && removed.outcome == "removed", "reports native removal without claiming delivery");
                adapter.cancel();

                NativeRuntime.reset();
                NativeRuntime.task.responded = true;
                NativeRuntime.receive(74, 4, 2);
                adapter = new EscortTransit(owner);
                assert(adapter.read().kind == "other", "SS-only preserves an S order");
                assert(adapter.read(5, true).kind == "settling", "both selections can settle the held S order");
                assert(!adapter.advance(74), "SS dispatch cannot handle this S order");
                var delivery:Object = {};
                panel = NativeRuntime.showCommit(owner, 74, 2);
                assert(adapter.advance(74, false, 4, delivery) && panel.clicked == 1, "native S settlement is clicked once");
                adapter.cancel();
                adapter = new EscortTransit(owner);
                assert(adapter.read(4).kind == "settling", "a stopped S order can be restored");
                assert(!adapter.advance(74, false, 4, delivery) && panel.clicked == 1, "restart does not submit the same S delivery twice");
                NativeRuntime.complete(74);
                assert(adapter.read(4).outcome == "completed", "the native receipt settles S");
                adapter.cancel();
                report("PASS production EscortTransit: grade locking, movement, battle gate, native continuation, single submit, terminal receipts, and escort bonus popup isolation");
            }
            catch (error:Error) { report("FAIL continuation " + error.message + " " + error.getStackTrace()); }
        }

        private function assert(condition:Boolean, description:String):void
        {
            if (!condition) throw new Error("FAIL " + description);
        }

        private function testEscortRewardPopup(owner:Sprite):void
        {
            var cnTitle:String = "恭喜你获得额外物品奖励！";
            var brTitle:String = "Parabéns por obter prêmios extras!";
            var closer:EscortRewardPopup = new EscortRewardPopup(owner, cnTitle);
            closer.watchOrder(91);
            assert(closer.observe() == EscortRewardPopup.ABSENT, "reports no eligible popup when the order starts");
            var unrelated:ItemIconBox = new ItemIconBox();
            unrelated.data = [{id:1, num:1}];
            owner.addChild(unrelated);
            BoxManager.showingList = [unrelated];
            EscortRewardEvidence.show(cnTitle, unrelated.data as Array);
            assert(closer.observe() == EscortRewardPopup.ABSENT && unrelated.clickCount == 0,
                "a same-title popup shown during transit without this order's receipt cannot be adopted");
            EscortRewardEvidence.finishOrder(92, cnTitle, unrelated.data as Array);
            assert(closer.observe() == EscortRewardPopup.ABSENT && unrelated.clickCount == 0,
                "a different native task receipt does not confer ownership");

            var reward:ItemIconBox = new ItemIconBox();
            reward.data = [{id:1, num:1}];
            var button:Object = reward.content.getChildByName("okBtn");
            button.enabled = false;
            EscortRewardEvidence.finishOrder(91, cnTitle, reward.data as Array);
            assert(closer.observe() == EscortRewardPopup.ABSENT && unrelated.clickCount == 0,
                "same contents in a different payload object cannot claim the other popup");
            owner.addChild(reward);
            BoxManager.showingList = [unrelated, reward];
            assert(closer.observe() == EscortRewardPopup.OPEN && reward.clickCount == 0,
                "recognizes the exact native payload and waits for its button");
            button.enabled = true;
            var cover:ModalCover = new ModalCover();
            owner.addChild(cover);
            BoxManager.showingList = [unrelated, reward, cover];
            assert(closer.observe() == EscortRewardPopup.COVERED && reward.clickCount == 0, "waits under another modal");
            cover.modal = false;
            assert(closer.observe() == EscortRewardPopup.COVERED && reward.clickCount == 0, "waits under a nonmodal box");
            BoxManager.showingList = [unrelated, reward];
            assert(closer.observe() == EscortRewardPopup.OPEN && reward.clickCount == 1 && unrelated.clickCount == 0,
                "confirms only the linked instance once it is topmost");
            assert(closer.observe() == EscortRewardPopup.RETIRED && reward.clickCount == 1, "waits for the exact instance to retire");
            closer.release();
            var brReward:ItemIconBox = new ItemIconBox();
            brReward.data = [{id:1, num:1}];
            Object(brReward.content.getChildByName("txt")).text = brTitle;
            owner.addChild(brReward);
            BoxManager.showingList = [brReward];
            closer = new EscortRewardPopup(owner, brTitle);
            closer.watchOrder(93);
            EscortRewardEvidence.finishOrder(93, brTitle, brReward.data as Array);
            assert(closer.observe() == EscortRewardPopup.OPEN && brReward.clickCount == 1, "handles the linked Portuguese escort bonus");
            closer.release();
            BoxManager.showingList = [];
        }

        private function testLocalizedDeliveryButton():void
        {
            var task:Object = {id:91, type:1, state:2, receiveTime:123,
                cfg:{commitNpcSceneId:12, commitNpcId:99}};
            var model:Object = {getTaskInfosByNpc:function(scene:int, npc:int):Array { return [task]; }};
            var app:Object = {globelInfo:{sceneId:12}};
            var labels:Array = ["完成任务", "Completar missão"];
            for each (var label:String in labels)
            {
                var dialog:TaskNpcDialog = new TaskNpcDialog(label);
                dialog.taskNpcCfg = {listId:99};
                var delivery:EscortDeliveryNpc = new EscortDeliveryNpc();
                var button:Object = dialog.content.yesBtn;
                assert(delivery.step(dialog, task, model, app) && button.clicks == 1,
                    "submits only the native delivery button for the localized label " + label);
                assert(delivery.step(dialog, task, model, app) && button.clicks == 1,
                    "does not repeat a localized delivery submission");
            }
        }

        private function report(message:String):void
        {
            ExternalInterface.call("fixtureComplete", message);
        }
    }
}
