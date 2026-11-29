package fixture
{
    import flash.events.Event;
    import com.tencent.morefun.framework.apf.core.facade.Facade;
    import task.commands.RequestRewardTaskCommand;
    import ui.command.ShowItemIconBoxCommand;

    public final class EscortRewardEvidence
    {
        public static function finishOrder(id:int, title:String, data:Array):void
        {
            var request:RequestRewardTaskCommand = new RequestRewardTaskCommand(id);
            request.addEventListener("finish", function(event:Event):void { show(title, data); });
            Facade.getInstance().commandManager.dispatchEvent(new RewardCommandRequest(request));
            request.dispatchEvent(new Event("finish"));
        }

        public static function show(title:String, data:Array):void
        {
            Facade.getInstance().commandManager.dispatchEvent(
                new RewardCommandRequest(new ShowItemIconBoxCommand(title, data)));
        }
    }
}

import flash.events.Event;

final class RewardCommandRequest extends Event
{
    public var command:Object;

    public function RewardCommandRequest(command:Object)
    {
        super("commandRequest");
        this.command = command;
    }
}
