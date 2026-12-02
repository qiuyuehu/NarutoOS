package
{
    import flash.display.DisplayObjectContainer;
    import flash.display.Sprite;
    import fixture.EscortRewardEvidence;
    import flash.events.MouseEvent;
    import flash.external.ExternalInterface;
    import flash.text.TextField;
    import flash.utils.getTimer;
    import base.ApplicationData;
    import narutoos.daily.DailyAssistant;
    import narutoos.daily.DailyQueue;
    import narutoos.daily.EscortNativePanel;
    import narutoos.daily.DailyTaskFactory;
    import narutoos.daily.EscortTransit;
    import narutoos.daily.IDailyTask;
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import com.tencent.morefun.naruto.plugin.RSModel.modules.popup.system.ItemIconBox;

    public final class EscortQueueFixture extends Sprite
    {
        private var owner:Sprite;
        private var application:ApplicationData;
        private var assistant:DailyAssistant;
        private var queue:DailyQueue;
        private var started:Array = [];
        private var finished:Array = [];
        private var progress:Array = [];
        private var task:IDailyTask;
        private var factory:DailyTaskFactory;
        private var next:QueueNextTask;
        private var nextDone:Function;
        private var windowProgress:Object;
        private var both:Boolean;
        private var reward:ItemIconBox;
        private var cover:Sprite;
        private var settledOrder:int;

        public function EscortQueueFixture()
        {
            ExternalInterface.addCallback("perform", perform);
            owner = new Sprite();
            addChild(owner);
            application = ApplicationData.singleton;
            reset();
        }

        private function reset(brazil:Boolean = false):void
        {
            if (queue != null) queue.cancel();
            removeAssistant();
            EscortNativePanel.reset();
            EscortTransit.reset();
            started = [];
            finished = [];
            progress = [];
            task = null;
            next = null;
            nextDone = null;
            windowProgress = {};
            factory = new DailyTaskFactory(brazil, owner);
            reward = null;
            settledOrder = 0;
            cover = null;
            BoxManager.showingList = [];
            queue = new DailyQueue(createTask, onProgress, onFinished);
        }

        private function createTask(id:String, done:Function, report:Function, hasNext:Boolean):IDailyTask
        {
            started.push(id);
            if (id == "escort" || id == "escortS")
            {
                var grade:int = id == "escortS" ? 4 : 5;
                task = factory.create(id, done, report, windowProgress, grade, both);
                return task;
            }
            nextDone = done;
            next = new QueueNextTask(function():void {});
            return next;
        }

        private function onProgress(value:String):void { progress.push(value); }
        private function onFinished(value:String):void { finished.push(value); }

        private function startAssistantS(value:String):void
        {
            var fields:Array = value.split("|");
            application.selfInfo.uin = 762;
            application.selfInfo.svrId = 101;
            application.selfInfo.role = int(fields[1]);
            if (fields[0] == "br") DailyAssistant.installBR(owner, 0, 0);
            else DailyAssistant.install(owner, 0, 0);
            assistant = owner.getChildByName("narutoosDailyAssistant") as DailyAssistant;
            var controls:DisplayObjectContainer = assistant.getChildByName("dailyControls") as DisplayObjectContainer;
            clickControl(controls, "entry");
            var modal:DisplayObjectContainer = stage.getChildByName("dailyAssistantModal") as DisplayObjectContainer;
            var panel:DisplayObjectContainer = modal.getChildByName("panel") as DisplayObjectContainer;
            if (panel.getChildByName("autoModeAfterDaily").accessibilityProperties.description == "已勾选")
                clickControl(panel, "autoModeAfterDaily");
            if (panel.getChildByName("escortS").accessibilityProperties.description != "已勾选")
                clickControl(panel, "escortS");
            clickControl(panel, "execute");
        }

        private static function clickControl(parent:DisplayObjectContainer, name:String):void
        {
            parent.getChildByName(name).dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
        }

        private function removeAssistant():void
        {
            if (assistant == null) return;
            owner.removeChild(assistant);
            assistant = null;
        }

        private function assistantStatus():String
        {
            if (assistant == null) return "";
            var runtime:DisplayObjectContainer = stage.getChildByName("narutoosDailyRuntimeControls") as DisplayObjectContainer;
            if (runtime != null) return runtime.getChildByName("stop").accessibilityProperties.name;
            var modal:DisplayObjectContainer = assistant.getChildByName("dailyAssistantModal") as DisplayObjectContainer;
            var panel:DisplayObjectContainer = modal.getChildByName("panel") as DisplayObjectContainer;
            return TextField(panel.getChildByName("status")).text;
        }

        private function setPanel(value:String):void
        {
            var fields:Array = value.split("|");
            EscortNativePanel.panelView = String(fields[0]);
            EscortNativePanel.offerKind = fields.length > 1 ? String(fields[1]) : "wait";
            EscortNativePanel.offerId = fields.length > 2 ? int(fields[2]) : 0;
            EscortNativePanel.refreshLeft = fields.length > 3 ? int(fields[3]) : 0;
            EscortNativePanel.freeAcceptLeft = fields.length > 4 ? int(fields[4]) : 0;
            EscortNativePanel.message = fields.length > 5 ? String(fields[5]) : "";
            EscortNativePanel.allowedFree = fields.length <= 6 || fields[6] != "paid";
        }

        private function setTransit(value:String):void
        {
            var fields:Array = value.split("|");
            EscortTransit.stateKind = String(fields[0]);
            EscortTransit.orderId = fields.length > 1 ? int(fields[1]) : 0;
            EscortTransit.message = fields.length > 2 ? String(fields[2]) : "";
            EscortTransit.hard = fields.length > 3 ? int(fields[3]) : 5;
            EscortTransit.outcome = fields.length > 4 ? String(fields[4]) : "";
            EscortTransit.receivedAt = fields.length > 5 ? int(fields[5]) : EscortTransit.orderId;
            if (EscortTransit.stateKind == "ended" && EscortTransit.outcome == "completed")
                settledOrder = EscortTransit.orderId;
        }

        private function perform(action:String, value:String = ""):Object
        {
            if (action == "reset") reset(value == "br");
            else if (action == "startAssistantS") startAssistantS(value);
            else if (action == "removeAssistant") removeAssistant();
            else if (action == "start")
            {
                var ids:Array = value ? value.split(",") : ["escort", "next"];
                both = ids.indexOf("escort") >= 0 && ids.indexOf("escortS") >= 0;
                factory.beginRound();
                queue.start(ids);
            }
            else if (action == "panel") setPanel(value);
            else if (action == "transit") setTransit(value);
            else if (action == "cancel") queue.cancel();
            else if (action == "completeNext" && nextDone != null) nextDone(DailyQueue.COMPLETE, "next done");
            else if (action == "popup") showReward(value);
            else if (action == "rewardReceipt") prepareReward(value);
            else if (action == "showPreparedPopup") showPreparedReward(value);
            else if (action == "uncoverPopup")
            {
                if (cover && cover.parent) cover.parent.removeChild(cover);
                cover = null;
                BoxManager.showingList = reward ? [reward] : [];
            }
            else if (action == "closePopup") BoxManager.showingList = [];
            else if (action == "finishPopupClose")
            {
                if (reward && reward.parent) reward.parent.removeChild(reward);
            }
            return snapshot();
        }

        private function showReward(value:String):void
        {
            prepareReward(value);
            showPreparedReward(value);
        }

        private function prepareReward(value:String):void
        {
            var title:String = value == "pt" ? "Parabéns por obter prêmios extras!" : "恭喜你获得额外物品奖励！";
            reward = new ItemIconBox(title);
            EscortRewardEvidence.finishOrder(settledOrder, title, reward.data);
        }

        private function showPreparedReward(value:String):void
        {
            if (reward == null) return;
            owner.addChild(reward);
            BoxManager.showingList = [reward];
            if (value == "covered")
            {
                cover = new Sprite();
                owner.addChild(cover);
                BoxManager.showingList.push(cover);
            }
        }

        private function snapshot():Object
        {
            return {running:queue != null && queue.running, started:started.concat(), finished:finished.concat(),
                progress:progress.concat(), panel:EscortNativePanel.snapshot(), transit:EscortTransit.snapshot(),
                rewardClicks:reward ? reward.clickCount : 0,
                assistantStatus:assistantStatus(),
                gameClock:getTimer(),
                taskRunning:task != null && task.running, nextRunning:next != null && next.running};
        }
    }
}
